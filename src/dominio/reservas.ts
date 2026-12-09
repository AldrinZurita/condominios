// Reservas de áreas comunes. Los choques de horario los garantiza la base (EXCLUDE reservas_sin_solape);
// las comprobaciones de aquí dan el mensaje claro y evitan intentos inútiles.
import type { Ctx } from '../contexto.ts';
import * as u from '../util.ts';
import { aLegacy, avisarTema, bloquear, buscarPorCodigo, buscarUnidad, identificar, listar, moraDe, residenteDe, siguienteCodigo, unidadPorId } from './base.ts';

const ACTIVAS = ['confirmada', 'pendiente'];

// Busca un área por nombre aproximado ("churrasquera 1", "salon", "cancha")
export function buscarArea(ctx: Ctx, nombre: any) {
  const areas = ctx.cfg.areas || [];
  const q = u.normalizar(nombre);
  if (!q) return u.error('Indica el área común.');
  const exacta = areas.find((a) => u.normalizar(a.nombre) === q);
  if (exacta) return u.ok(exacta);
  const parciales = areas.filter((a) => {
    const n = u.normalizar(a.nombre);
    return n.includes(q) || q.includes(n) || n.split(' ')[0] === q.split(' ')[0];
  });
  if (parciales.length === 1) return u.ok(parciales[0]);
  if (parciales.length > 1) return u.error(`Hay varias áreas que coinciden: ${parciales.map((a) => a.nombre).join(', ')}. ¿Cuál quieres?`);
  const reservables = areas.filter((a) => a.reservable).map((a) => a.nombre).join(', ');
  return u.error(`No existe el área "${nombre}". Las áreas reservables son: ${reservables}.`);
}

// Bloques posibles de un área: [{inicio, fin}]
export function bloquesDe(area: any) {
  if (area.modo === 'turnos') {
    const h = u.parsearHorario(area.horario || '00:00-24:00');
    const dur = Number(area.duracion_turno) || 60;
    const res: { inicio: string; fin: string }[] = [];
    for (const [a, b] of h.rangos || []) for (let m = a; m + dur <= b; m += dur) res.push({ inicio: u.deMin(m), fin: u.deMin(m + dur) });
    return res;
  }
  return (area.bloques || []).map((b: string) => { const [i, f] = b.split('-'); return { inicio: i.trim(), fin: f.trim() }; });
}

const rangoDe = (inicio: string, fin: string) => u.rango(`${inicio}-${fin}`);
const seSolapan = (a: number[], b: number[]) => a[0] < b[1] && b[0] < a[1];

function abreEseDia(area: any, fecha: string) {
  const h = u.parsearHorario(area.horario || '');
  return h.siempre || !h.dias || h.dias.has(u.diaSemana(fecha));
}

// Reservas vivas del área que tocan ese día, como rangos en minutos desde las 00:00 de `fecha`
// (pueden empezar antes de 0 si vienen de un evento de la noche anterior que cruza la medianoche).
async function ocupadasEn(ctx: Ctx, area: string, fecha: string) {
  const { rows } = await ctx.c.query(
    `SELECT r.codigo, to_char(r.inicio, 'HH24:MI') AS inicio, to_char(r.fin, 'HH24:MI') AS fin,
            (extract(epoch FROM (r.inicia_en - $2::date)) / 60)::int AS a, (extract(epoch FROM (r.termina_en - $2::date)) / 60)::int AS b
     FROM reservas r JOIN areas ar ON ar.id = r.area_id
     WHERE ar.nombre = $1 AND r.estado IN ('pendiente', 'confirmada')
       AND r.termina_en > $2::date AND r.inicia_en < ($2::date + 1)`, [area, fecha]);
  return rows as { codigo: string; inicio: string; fin: string; a: number; b: number }[];
}

// {area, fecha, bloques:[{inicio, fin, libre}]}
export async function disponibilidad(ctx: Ctx, { area, fecha }: any = {}) {
  const ra = buscarArea(ctx, area);
  if (!ra.ok) return ra;
  const a = ra.data;
  if (!a.reservable) return u.error(`${a.nombre} no se reserva${a.horario ? `: es de uso libre, horario ${a.horario}` : ''}.`);
  if (!u.fechaValida(fecha)) return u.error('La fecha debe tener el formato AAAA-MM-DD.');
  if (!abreEseDia(a, fecha)) return u.error(`${a.nombre} no abre ese día (horario ${a.horario}).`);
  const ocupadas = await ocupadasEn(ctx, a.nombre, fecha);
  const bloques = bloquesDe(a).map((b) => ({
    ...b, libre: !ocupadas.some((o) => seSolapan([o.a, o.b], rangoDe(b.inicio, b.fin))),
  }));
  return u.ok({ area: a.nombre, fecha, bloques });
}

// Valida inicio/fin contra los bloques o turnos del área; devuelve {inicio, fin}
function validarHorario(area: any, inicio: string, fin?: string) {
  if (!u.horaValida(inicio)) return u.error('La hora de inicio debe tener el formato HH:MM.');
  if (fin && !u.horaValida(fin)) return u.error('La hora de fin debe tener el formato HH:MM.');
  const bloques = bloquesDe(area);
  if (area.modo === 'turnos') {
    const dur = Number(area.duracion_turno) || 60;
    const finReal = fin || u.deMin(u.aMin(inicio) + dur);
    const [a, b] = rangoDe(inicio, finReal);
    const h = u.parsearHorario(area.horario || '00:00-24:00');
    const dentro = (h.rangos || []).some(([x, y]) => a >= x && b <= y && (a - x) % dur === 0 && (b - a) % dur === 0);
    if (!dentro) return u.error(`Horario no válido para ${area.nombre}: turnos de ${dur} min entre ${area.horario}.`);
    return u.ok({ inicio, fin: finReal });
  }
  const b = bloques.find((x) => x.inicio === inicio && (!fin || x.fin === fin));
  if (!b) return u.error(`Horario no válido para ${area.nombre}. Bloques disponibles: ${bloques.map((x) => `${x.inicio}–${x.fin}`).join(' o ')}.`);
  return u.ok(b);
}

const PERSONAL = ['caseta', 'admin', 'directiva'];
export const NOMBRE_ROL: Record<string, string> = { caseta: 'Caseta', admin: 'Administración', directiva: 'La directiva' };

// Residente titular de una unidad: el propietario o, si no hay, el primero
const titularDe = (uc: any) => (uc.residentes || []).find((r: any) => r.rol === 'propietario') || (uc.residentes || [])[0] || null;
export { titularDe };

// Quién reserva y a nombre de qué unidad.
// Residente: su unidad (si es multiunidad puede elegir una de las suyas).
// Caseta/admin/directiva: `unidad` es obligatoria y la reserva queda a nombre del titular.
export async function solicitanteReserva(ctx: Ctx, telefono: string, unidad?: string) {
  const ident = await identificar(ctx, telefono);
  if (PERSONAL.includes(ident.rol)) {
    if (!unidad || !String(unidad).trim()) return u.error('Indica a nombre de qué unidad es la reserva (ej. "Mz 3 - Casa 12").');
    const uc = buscarUnidad(ctx, unidad);
    if (!uc) return u.error(`No encontré la unidad "${unidad}".`);
    const tit = titularDe(uc);
    return u.ok({
      unidad: uc.id, nombre: tit ? tit.nombre : null, telefono: tit ? u.normalizarTelefono(tit.telefono) : null, unidadCfg: uc,
      por: { rol: ident.rol, nombre: ident.nombre, telefono: u.normalizarTelefono(telefono) },
    } as any);
  }
  const quien = await residenteDe(ctx, telefono);
  if (!quien.ok) return quien;
  if (unidad && ident.unidades && ident.unidades.length > 1) {
    const uc = buscarUnidad(ctx, unidad);
    if (uc && ident.unidades.includes(uc.id)) return u.ok({ ...quien.data, unidad: uc.id, unidadCfg: uc, por: null } as any);
  }
  return u.ok({ ...quien.data, por: null } as any);
}

async function choqueDe(ctx: Ctx, area: string, fecha: string, ini: string, fn: string) {
  const nuevo = rangoDe(ini, fn);
  return (await ocupadasEn(ctx, area, fecha)).find((o) => seSolapan([o.a, o.b], nuevo)) || null;
}

const msgOcupada = (a: any, fecha: string, ch: { inicio: string; fin: string }) =>
  `${a.nombre} ya está ocupada el ${u.fechaCorta(fecha)} de ${ch.inicio} a ${ch.fin}.`;

// Valida reglas → {id:'R-n', estado:'confirmada'|'pendiente', ...}
// v2: caseta/admin/directiva pasan `unidad` y se avisa al residente titular.
export async function crearReserva(ctx: Ctx, { telefono, unidad: unidadPedida, area, fecha, inicio, fin, invitados }: any = {}) {
  const quien: any = await solicitanteReserva(ctx, telefono, unidadPedida);
  if (!quien.ok) return quien;
  const { unidad, nombre, por } = quien.data;
  const telTitular = quien.data.telefono;
  const cfg = ctx.cfg;

  const ra = buscarArea(ctx, area);
  if (!ra.ok) return ra;
  const a = ra.data;
  if (!a.reservable) return u.error(`${a.nombre} no se reserva${a.horario ? `: es de uso libre, horario ${a.horario}` : ''}.`);
  if (!u.fechaValida(fecha)) return u.error('La fecha debe tener el formato AAAA-MM-DD.');
  if (!abreEseDia(a, fecha)) return u.error(`${a.nombre} no abre ese día (horario ${a.horario}).`);

  const rh = validarHorario(a, inicio, fin);
  if (!rh.ok) return rh;
  const { inicio: ini, fin: fn } = rh.data;

  const nInv = invitados === undefined || invitados === null || invitados === '' ? 0 : Number(invitados);
  if (!Number.isInteger(nInv) || nInv < 0) return u.error('La cantidad de invitados debe ser un número entero.');
  if (a.max_invitados != null && nInv > a.max_invitados) return u.error(`${a.nombre} admite máximo ${a.max_invitados} invitados.`);

  // Anticipación
  const faltanMin = u.minutosHasta(fecha, ini);
  if (faltanMin <= 0) return u.error('Esa fecha y hora ya pasaron.');
  const minHoras = Number(a.anticipacion_min_horas) || 0;
  if (faltanMin < minHoras * 60) return u.error(`${a.nombre} se reserva con al menos ${minHoras} horas de anticipación.`);
  if (a.anticipacion_max_dias && faltanMin > a.anticipacion_max_dias * 1440) return u.error(`${a.nombre} se reserva con máximo ${a.anticipacion_max_dias} días de anticipación.`);

  // Bloqueo por mora (calculada de los cargos de expensas)
  if (cfg.politicas && cfg.politicas.bloqueo_por_mora) {
    const mora = await moraDe(ctx, unidad);
    if (mora.estado === 'en_mora') {
      return u.error(`No se puede reservar: la unidad ${unidad} tiene expensas pendientes (Bs ${mora.saldo}). Regulariza con la administración para habilitar reservas.`);
    }
  }

  // Dos pedidos simultáneos de la misma unidad no pueden pasarse del límite mensual
  await bloquear(ctx, `reserva-unidad:${unidad}`);
  if (a.max_reservas_por_unidad_mes) {
    const mes = fecha.slice(0, 7);
    const { rows } = await ctx.c.query(
      `SELECT count(*)::int AS n FROM v_reservas WHERE unidad = $1 AND area = $2 AND to_char(fecha, 'YYYY-MM') = $3 AND estado IN ('confirmada', 'pendiente')`,
      [unidad, a.nombre, mes]);
    const n = rows[0].n;
    if (n >= a.max_reservas_por_unidad_mes) return u.error(`${por ? `La unidad ${unidad}` : 'Tu unidad'} ya tiene ${n} reserva(s) de ${a.nombre} este mes (máximo ${a.max_reservas_por_unidad_mes}).`);
  }

  // Solape: aviso claro; la base lo vuelve a garantizar al insertar
  const choque = await choqueDe(ctx, a.nombre, fecha, ini, fn);
  if (choque) return u.error(msgOcupada(a, fecha, choque));

  const estado = a.aprobacion === 'admin' ? 'pendiente' : 'confirmada';
  let id: string;
  await ctx.c.query('SAVEPOINT reserva');
  try {
    const { rows } = await ctx.c.query(
      `INSERT INTO reservas (condominio_id, codigo, unidad_id, persona_id, creada_por_persona_id, creada_por, area_id, fecha, inicio, fin, invitados, estado, costo_centavos, garantia_centavos)
       VALUES (app_condominio(), siguiente_codigo('R'), (SELECT id FROM unidades WHERE codigo = $1), (SELECT id FROM personas WHERE telefono = $2),
               (SELECT id FROM personas WHERE telefono = $3), $4::jsonb, (SELECT id FROM areas WHERE nombre = $5), $6, $7, $8, $9, $10, $11, $12)
       RETURNING codigo`,
      [unidad, telTitular, por ? por.telefono : null, por ? JSON.stringify(por) : null, a.nombre, fecha, ini, fn, nInv, estado,
        Math.round((a.costo || 0) * 100), Math.round((a.garantia || 0) * 100)]);
    id = rows[0].codigo;
    await ctx.c.query('RELEASE SAVEPOINT reserva');
  } catch (e: any) {
    await ctx.c.query('ROLLBACK TO SAVEPOINT reserva');
    if (e.code === '23P01') {   // otra reserva ganó la carrera
      const ch = await choqueDe(ctx, a.nombre, fecha, ini, fn);
      return u.error(ch ? msgOcupada(a, fecha, ch) : `${a.nombre} ya está ocupada en ese horario.`);
    }
    throw e;
  }

  const resumen = `${a.nombre} · ${u.fechaCorta(fecha)} · ${ini}–${fn} · ${nInv} invitados · ${unidad} (${nombre})`;
  if (estado === 'confirmada') {
    await avisarTema(ctx, 'reservas', `📅 Reserva ${id} confirmada · ${resumen}. Dejar pasar a sus invitados.`);
  } else {
    const costo = a.costo ? ` · Bs ${a.costo}${a.garantia ? ` + garantía Bs ${a.garantia}` : ''}` : '';
    await avisarTema(ctx, 'reservas_aprobacion', `📝 Reserva ${id} pendiente de aprobación · ${resumen}${costo}. Responde "aprobar ${id}" o "rechazar ${id} motivo".`);
  }
  // Reserva hecha por el personal: se avisa al residente titular
  if (por && telTitular) {
    const pago = a.costo ? ` Costo Bs ${a.costo}${a.garantia ? ` + garantía Bs ${a.garantia}` : ''}.` : '';
    await ctx.enviar(telTitular, `📅 ${NOMBRE_ROL[por.rol]} reservó a tu nombre ${a.nombre} · ${u.fechaCorta(fecha)} · ${ini}–${fn} · ${nInv} invitados (${id}, ${estado}).${pago} Si no la pediste, avísame y la cancelo.`);
  }
  return u.ok({ ...(await buscarPorCodigo(ctx, 'v_reservas', id)), reglas: a.reglas || null });
}

// Bloquea la fila para que dos cambios de estado simultáneos no se pisen; devuelve el estado actual
async function estadoBloqueado(ctx: Ctx, tabla: string, codigo: string): Promise<string | null> {
  const { rows } = await ctx.c.query(`SELECT estado FROM ${tabla} WHERE upper(codigo) = upper($1) FOR UPDATE`, [codigo]);
  return rows[0] ? rows[0].estado : null;
}

// Residente: solo las de su unidad. v2: admin/directiva pueden cancelar cualquiera (se avisa al residente).
export async function cancelarReserva(ctx: Ctx, { telefono, id }: any = {}) {
  const ident = await identificar(ctx, telefono);
  const esAdmin = ident.rol === 'admin' || ident.rol === 'directiva';
  let quien: any = null;
  if (!esAdmin) {
    quien = await residenteDe(ctx, telefono);
    if (!quien.ok) return quien;
  }
  let item = await buscarPorCodigo(ctx, 'v_reservas', id);
  if (!item || (!esAdmin && item.unidad !== quien.data.unidad)) return u.error(esAdmin ? `No existe la reserva ${id}.` : `No encontré la reserva ${id} en tu unidad.`);
  const actual = await estadoBloqueado(ctx, 'reservas', item.id);
  if (!ACTIVAS.includes(actual!)) return u.error(`La reserva ${item.id} ya está ${actual}.`);
  const estabaConfirmada = actual === 'confirmada';
  const extra: any = { cancelada_en: u.ahoraIso() };
  if (esAdmin) extra.cancelada_por = { rol: ident.rol, nombre: ident.nombre };
  await ctx.c.query(`UPDATE reservas SET estado = 'cancelada', actualizado_en = now(), extra = extra || $2::jsonb WHERE codigo = $1`, [item.id, JSON.stringify(extra)]);
  item = await buscarPorCodigo(ctx, 'v_reservas', item.id);
  const txt = `❌ Reserva ${item.id} cancelada · ${item.area} · ${u.fechaCorta(item.fecha)} · ${item.inicio}–${item.fin} · ${item.unidad}.`;
  await avisarTema(ctx, estabaConfirmada ? 'reservas' : 'reservas_aprobacion', txt);
  if (esAdmin && item.telefono) {
    await ctx.enviar(item.telefono, `${txt.replace('❌ Reserva', '❌ La administración canceló tu reserva')} Si tienes dudas, escríbeme.`);
  }
  return u.ok(item);
}

// Reservas de la unidad desde hoy en adelante (privacidad: solo su unidad)
export async function misReservas(ctx: Ctx, telefono: string) {
  const quien: any = await residenteDe(ctx, telefono);
  if (!quien.ok) return quien;
  const lista = await listar(ctx, 'v_reservas', 'unidad = $1 AND fecha >= $2', [quien.data.unidad, u.hoy()], 'fecha, inicio');
  return u.ok(lista);
}

async function resolver(ctx: Ctx, id: any, nuevo: 'confirmada' | 'rechazada', extra: any) {
  const item = await buscarPorCodigo(ctx, 'v_reservas', id);
  if (!item) return { error: u.error(`No existe la reserva ${id}.`) };
  const actual = await estadoBloqueado(ctx, 'reservas', item.id);
  if (actual !== 'pendiente') return { error: u.error(`La reserva ${item.id} está ${actual}, no pendiente.`) };
  await ctx.c.query(`UPDATE reservas SET estado = $2, actualizado_en = now(), extra = extra || $3::jsonb WHERE codigo = $1`,
    [item.id, nuevo, JSON.stringify({ resuelta_en: u.ahoraIso(), ...extra })]);
  return { item: await buscarPorCodigo(ctx, 'v_reservas', item.id) };
}

export async function aprobarReserva(ctx: Ctx, id: any) {
  const r = await resolver(ctx, id, 'confirmada', {});
  if (r.error) return r.error;
  const item = r.item;
  if (item.telefono) await ctx.enviar(item.telefono, `✅ Tu reserva ${item.id} (${item.area} · ${u.fechaCorta(item.fecha)} · ${item.inicio}–${item.fin}) fue aprobada por la administración.`);
  await avisarTema(ctx, 'reservas', `📅 Reserva ${item.id} confirmada · ${item.area} · ${u.fechaCorta(item.fecha)} · ${item.inicio}–${item.fin} · ${item.invitados} invitados · ${item.unidad}.`);
  return u.ok(item);
}

export async function rechazarReserva(ctx: Ctx, id: any, motivo?: string) {
  const r = await resolver(ctx, id, 'rechazada', { motivo_rechazo: motivo ? String(motivo) : null });
  if (r.error) return r.error;
  const item = r.item;
  if (item.telefono) await ctx.enviar(item.telefono, `❌ Tu reserva ${item.id} (${item.area} · ${u.fechaCorta(item.fecha)} · ${item.inicio}–${item.fin}) no fue aprobada.${motivo ? ` Motivo: ${motivo}.` : ''} Si quieres, te ayudo a buscar otra fecha.`);
  return u.ok(item);
}

// Reservas activas de una fecha (por defecto hoy), ordenadas por hora
export async function reservasDelDia(ctx: Ctx, fecha?: string) {
  const f = fecha || u.hoy();
  if (!u.fechaValida(f)) return u.error('La fecha debe tener el formato AAAA-MM-DD.');
  return u.ok(await listar(ctx, 'v_reservas', `fecha = $1 AND estado IN ('confirmada', 'pendiente')`, [f], 'inicio'));
}

export { unidadPorId, aLegacy };
