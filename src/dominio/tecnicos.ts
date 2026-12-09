// Técnicos y servicios a domicilio (ELFEC, SEMAPA, proveedores...)
import type { Ctx } from '../contexto.ts';
import * as u from '../util.ts';
import { avisarTema, bloquear, buscarPorCodigo, buscarUnidad, identificar, residenteDe } from './base.ts';
import { enviarComunicado } from './comunicados.ts';

const ADB: Record<string, string> = { 'ingresó': 'ingreso', 'salió': 'salio', 'no_llegó': 'no_llego' };
const ESTADOS_INACTIVOS = ['no_llego', 'cancelado'];

const INSERT = `INSERT INTO tecnicos (condominio_id, codigo, unidad_id, persona_id, servicio, empresa, contacto, telefono_contacto, solicitado_por,
    motivo, fecha, desde, hasta, alcance, origen, estado)
  VALUES (app_condominio(), siguiente_codigo('T'), (SELECT id FROM unidades WHERE codigo = $1), (SELECT id FROM personas WHERE telefono = $2),
    $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'esperado') RETURNING codigo`;

// 'T-n', avisa a caseta
export async function registrarTecnico(ctx: Ctx, { telefono, servicio, motivo, fecha, desde, hasta }: any = {}) {
  const quien: any = await residenteDe(ctx, telefono);
  if (!quien.ok) return quien;
  if (!servicio || !String(servicio).trim()) return u.error('Indica el servicio o la empresa del técnico.');
  const f = fecha || u.hoy();
  if (!u.fechaValida(f)) return u.error('La fecha debe tener el formato AAAA-MM-DD.');
  if (f < u.hoy()) return u.error('La fecha ya pasó.');
  if (desde && !u.horaValida(desde)) return u.error('La hora "desde" debe tener el formato HH:MM.');
  if (hasta && !u.horaValida(hasta)) return u.error('La hora "hasta" debe tener el formato HH:MM.');
  const { rows } = await ctx.c.query(INSERT, [quien.data.unidad, quien.data.telefono, String(servicio).trim(), null, null, null, null,
    motivo || null, f, desde || null, hasta || null, quien.data.unidad, 'residente']);
  const tecnico = await buscarPorCodigo(ctx, 'v_tecnicos', rows[0].codigo);
  const cuando = `${f === u.hoy() ? 'hoy' : u.fechaCorta(f)}${tecnico.franja ? ` ${tecnico.franja}` : ''}`;
  await avisarTema(ctx, 'tecnicos', `🔧 Técnico ${tecnico.id} · ${tecnico.servicio}${motivo ? ` (${motivo})` : ''} · ${cuando} · ${tecnico.unidad}. Responde "ingresó ${tecnico.id}" cuando entre.`);
  return u.ok(tecnico);
}

// Extra (fuera del contrato 2): caseta marca 'ingresó' | 'salió' | 'no_llegó'; avisa al residente
export async function marcarTecnico(ctx: Ctx, id: any, estado: any) {
  const e = u.normalizar(estado).replace(/\s+/g, '_');
  const mapa: Record<string, string> = { ingreso: 'ingresó', salio: 'salió', no_llego: 'no_llegó' };
  if (!mapa[e]) return u.error('Estado no válido. Usa: ingresó, salió, no_llegó.');
  const antes = await buscarPorCodigo(ctx, 'v_tecnicos', id);
  if (!antes) return u.error(`No existe el registro de técnico ${id}.`);
  await ctx.c.query('UPDATE tecnicos SET estado = $2, extra = extra || $3::jsonb WHERE codigo = $1', [antes.id, e, JSON.stringify({ marcado_en: u.ahoraIso() })]);
  const item = await buscarPorCodigo(ctx, 'v_tecnicos', id);
  if (item.telefono) await ctx.enviar(item.telefono, `🔧 El técnico ${item.servicio} (${item.id}) ${item.estado === 'no_llegó' ? 'quedó marcado como "no llegó"' : `${item.estado} a las ${u.ahora().hora}`}.`);
  return u.ok(item);
}

// ---------- v2: servicios externos ----------
function cfgServicios(ctx: Ctx) {
  const s = ctx.cfg.servicios_externos || {};
  return {
    horarios: (s.horarios || []) as any[],
    duracion: Number(s.duracion_franja_min) || 60,
    max: Number(s.max_por_franja) || 1,
    requisitos: (s.requisitos || null) as string | null,
  };
}

// Rangos [ini, fin] en minutos en que se reciben servicios externos esa fecha
function rangosDelDia(ctx: Ctx, fecha: string) {
  const dia = u.diaSemana(fecha);
  const res: number[][] = [];
  for (const h of cfgServicios(ctx).horarios) {
    const ph = u.parsearHorario(`${h.dias || ''} ${h.desde}-${h.hasta}`.trim());
    if (ph.siempre || ph.dias.has(dia)) res.push(...(ph.rangos || []));
  }
  return res;
}

type Ocupado = { fecha: string; a: number; b: number };

// Servicios con alcance condominio, vivos, entre dos fechas, como rangos en minutos
async function ocupados(ctx: Ctx, desde: string, hasta: string): Promise<Ocupado[]> {
  const { rows } = await ctx.c.query(
    `SELECT fecha, (extract(epoch FROM desde) / 60)::int AS a, (extract(epoch FROM hasta) / 60)::int AS b FROM tecnicos
     WHERE alcance = 'condominio' AND fecha BETWEEN $1 AND $2 AND desde IS NOT NULL AND hasta IS NOT NULL AND estado NOT IN ('no_llego', 'cancelado')`, [desde, hasta]);
  return rows;
}
const cuantos = (lista: Ocupado[], fecha: string, ini: number, fin: number) => lista.filter((o) => o.fecha === fecha && o.a < fin && ini < o.b).length;

// {franjas:[{fecha, desde, hasta, libre}]} para los próximos `dias` días con atención
export async function disponibilidadServicios(ctx: Ctx, { desde, dias }: any = {}) {
  const inicio = desde || u.hoy();
  if (!u.fechaValida(inicio)) return u.error('La fecha "desde" debe tener el formato AAAA-MM-DD.');
  const n = dias === undefined || dias === null || dias === '' ? 5 : Number(dias);
  if (!Number.isInteger(n) || n < 1 || n > 31) return u.error('"dias" debe ser un número entre 1 y 31.');
  const { duracion, max, requisitos } = cfgServicios(ctx);
  const lista = await ocupados(ctx, inicio, u.sumarDias(inicio, 62));
  const ahora = u.ahora();
  const ahoraAbs = u.minutosAbs(ahora.fecha, ahora.hora);
  const franjas: any[] = [];
  let conAtencion = 0;
  for (let i = 0; conAtencion < n && i < 62; i++) {
    const fecha = u.sumarDias(inicio, i);
    const rangos = rangosDelDia(ctx, fecha);
    if (!rangos.length) continue;
    conAtencion++;
    for (const [a, b] of rangos) {
      for (let m = a; m + duracion <= b; m += duracion) {
        if (u.minutosAbs(fecha, u.deMin(m)) <= ahoraAbs) continue;
        franjas.push({ fecha, desde: u.deMin(m), hasta: u.deMin(m + duracion), libre: cuantos(lista, fecha, m, m + duracion) < max });
      }
    }
  }
  return u.ok({ franjas, duracion_franja_min: duracion, requisitos });
}

function cuandoTexto(fecha: string) {
  if (fecha === u.hoy()) return 'Hoy';
  if (fecha === u.sumarDias(u.hoy(), 1)) return 'Mañana';
  return `El ${u.fechaCorta(fecha)}`;
}

// 'T-n'. Valida horario y franja libre; avisa a caseta. Alcance 'condominio' → comunicado
// automático a todos los residentes; alcance <id de unidad> → aviso a esa unidad.
export async function agendarServicioExterno(ctx: Ctx, { telefono, empresa, contacto, motivo, fecha, desde, hasta, alcance }: any = {}) {
  if (!empresa || !String(empresa).trim()) return u.error('Indica la empresa o servicio (ej. ELFEC).');
  if (!contacto || !String(contacto).trim()) return u.error('Indica el nombre de la persona que vendrá.');
  if (!u.fechaValida(fecha)) return u.error('La fecha debe tener el formato AAAA-MM-DD.');
  if (!u.horaValida(desde)) return u.error('La hora "desde" debe tener el formato HH:MM.');
  const { duracion, max, requisitos } = cfgServicios(ctx);
  const fin = hasta || u.deMin(u.aMin(desde) + duracion);
  if (!u.horaValida(fin)) return u.error('La hora "hasta" debe tener el formato HH:MM.');
  const ini = u.aMin(desde);
  const fn = u.aMin(fin);
  if (fn <= ini) return u.error('La hora "hasta" debe ser posterior a "desde".');
  if (u.minutosHasta(fecha, desde) <= 0) return u.error('Esa fecha y hora ya pasaron.');

  const horarios = cfgServicios(ctx).horarios.map((h) => `${h.dias} ${h.desde}-${h.hasta}`).join(', ');
  if (!rangosDelDia(ctx, fecha).some(([a, b]) => ini >= a && fn <= b)) {
    return u.error(`Fuera del horario para servicios externos (${horarios}).`);
  }

  // Alcance: todo el condominio o una unidad
  const alc = !alcance || u.normalizar(alcance) === 'condominio' ? 'condominio' : alcance;
  let uc: any = null;
  if (alc !== 'condominio') {
    uc = buscarUnidad(ctx, alc);
    if (!uc) return u.error(`No encontré la unidad "${alcance}".`);
  }

  // Dos externos pidiendo la misma franja a la vez: el segundo espera y ve la franja ocupada
  if (alc === 'condominio') {
    await bloquear(ctx, `servicio:${fecha}`);
    if (cuantos(await ocupados(ctx, fecha, fecha), fecha, ini, fn) >= max) {
      return u.error(`La franja ${desde}–${fin} del ${u.fechaCorta(fecha)} ya está ocupada por otro servicio. Consulta otras franjas libres.`);
    }
  }

  const tit = uc ? ((uc.residentes || []).find((r: any) => r.rol === 'propietario') || (uc.residentes || [])[0]) : null;
  const ident = await identificar(ctx, telefono);
  const telContacto = telefono ? u.normalizarTelefono(telefono) : null;
  const emp = String(empresa).trim();
  const { rows } = await ctx.c.query(INSERT, [uc ? uc.id : null, tit ? u.normalizarTelefono(tit.telefono) : null, emp, emp, String(contacto).trim(),
    telContacto, ident.rol, motivo ? String(motivo).trim() : null, fecha, desde, fin, uc ? uc.id : 'condominio', 'externo']);
  const id = rows[0].codigo;
  const tecnico = await buscarPorCodigo(ctx, 'v_tecnicos', id);

  const donde = uc ? uc.id : 'todo el condominio';
  const cuando = `${fecha === u.hoy() ? 'hoy' : u.fechaCorta(fecha)} ${tecnico.franja}`;
  await avisarTema(ctx, 'tecnicos', `🔧 Servicio externo ${id} · ${tecnico.empresa} (${tecnico.contacto}${tecnico.telefono_contacto && ident.rol === 'externo' ? `, ${tecnico.telefono_contacto}` : ''})${tecnico.motivo ? ` · ${tecnico.motivo}` : ''} · ${cuando} · ${donde}.${requisitos ? ` ${requisitos}` : ''} Responde "ingresó ${id}" cuando entre.`);

  let comunicado: string | null = null;
  if (uc) {
    for (const r of uc.residentes || []) {
      await ctx.enviar(r.telefono, `🔧 ${tecnico.empresa} (${tecnico.contacto}) irá a tu casa ${cuandoTexto(fecha).toLowerCase()} ${tecnico.franja}${tecnico.motivo ? ` por ${tecnico.motivo}` : ''} (${id}). Caseta ya está avisada.`);
    }
  } else {
    const texto = `${cuandoTexto(fecha)} ${desde}-${fin} ${tecnico.empresa} vendrá al condominio${tecnico.motivo ? ` para ${tecnico.motivo}` : ''} (${id}). El personal presentará credencial en caseta. Por favor, facilita el acceso si te lo piden.`;
    const rc: any = await enviarComunicado(ctx, { texto });
    if (rc.ok) comunicado = rc.data.id;
  }
  return u.ok({ ...tecnico, requisitos, comunicado });
}
