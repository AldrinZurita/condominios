// Visitas anunciadas y no anunciadas
import type { Ctx } from '../contexto.ts';
import * as u from '../util.ts';
import { avisarTema, buscarPorCodigo, buscarUnidad, residenteDe, siguienteCodigo } from './base.ts';
import { NOMBRE_ROL, solicitanteReserva, titularDe } from './reservas.ts';

const ESTADOS_MARCA = ['ingresó', 'no_llegó', 'rechazada'];
const ADB: Record<string, string> = { 'ingresó': 'ingreso', 'no_llegó': 'no_llego', rechazada: 'rechazada' };   // estado visible → guardado

// Acepta variantes sin tilde: 'ingreso', 'no_llego', 'no llegó'
function normalizarEstado(estado: any) {
  const e = u.normalizar(estado).replace(/\s+/g, '_');
  if (e === 'ingreso') return 'ingresó';
  if (e === 'no_llego') return 'no_llegó';
  if (e === 'rechazada' || e === 'rechazado') return 'rechazada';
  return null;
}

const INSERT = `INSERT INTO visitas (condominio_id, codigo, unidad_id, persona_id, nombre_visita, ci, placa, fecha, hora_aprox, tipo, recurrente, motivo, estado, extra)
  VALUES (app_condominio(), siguiente_codigo('V'), (SELECT id FROM unidades WHERE codigo = $1), (SELECT id FROM personas WHERE telefono = $2),
          $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12::jsonb) RETURNING id, codigo`;

// 'V-n', avisa a caseta. v2: caseta/admin/directiva pasan `unidad` (a nombre del titular, que recibe aviso).
export async function registrarVisita(ctx: Ctx, { telefono, unidad, nombre, fecha, hora, placa, ci, recurrente }: any = {}) {
  const quien: any = await solicitanteReserva(ctx, telefono, unidad);
  if (!quien.ok) return quien;
  const por = quien.data.por;
  if (!nombre || !String(nombre).trim()) return u.error('Indica el nombre de la visita.');
  const f = fecha || u.hoy();
  if (!u.fechaValida(f)) return u.error('La fecha debe tener el formato AAAA-MM-DD.');
  if (f < u.hoy()) return u.error('La fecha de la visita ya pasó.');
  if (hora && !u.horaValida(hora)) return u.error('La hora debe tener el formato HH:MM.');
  if (recurrente && recurrente.hasta && !u.fechaValida(recurrente.hasta)) return u.error('La fecha "hasta" de la visita recurrente debe tener el formato AAAA-MM-DD.');

  const { rows } = await ctx.c.query(INSERT, [quien.data.unidad, quien.data.telefono, String(nombre).trim(), ci || null, placa || null, f, hora || null,
    recurrente ? 'recurrente' : 'unica', recurrente ? JSON.stringify(recurrente) : null, null, 'esperada', JSON.stringify(por ? { registrada_por: por } : {})]);
  const id = rows[0].codigo;
  const visita = await buscarPorCodigo(ctx, 'v_visitas', id);
  if (por && visita.telefono) {
    await ctx.enviar(visita.telefono, `🚗 ${NOMBRE_ROL[por.rol]} registró a tu nombre la visita de ${visita.nombre_visita} · ${f === u.hoy() ? 'hoy' : u.fechaCorta(f)}${hora ? ` ~${hora}` : ''} (${id}).`);
  }

  const partes = [`🚗 Visita ${id}`, visita.nombre_visita];
  if (placa) partes.push(`auto ${placa}`);
  if (ci) partes.push(`CI ${ci}`);
  partes.push(f === u.hoy() ? `hoy${hora ? ` ~${hora}` : ''}` : `${u.fechaCorta(f)}${hora ? ` ~${hora}` : ''}`);
  if (recurrente) partes.push(`recurrente${recurrente.dias ? ` (${[].concat(recurrente.dias).join(', ')})` : ''}${recurrente.hasta ? ` hasta ${u.fechaCorta(recurrente.hasta)}` : ''}`);
  partes.push(visita.unidad);
  await avisarTema(ctx, 'visitas', `${partes.join(' · ')}. Responde "ingresó ${id}" cuando entre.`);
  return u.ok(visita);
}

// 'ingresó'|'no_llegó'|'rechazada', avisa al residente
export async function marcarVisita(ctx: Ctx, id: any, estado: any) {
  const e = normalizarEstado(estado);
  if (!e) return u.error(`Estado no válido. Usa: ${ESTADOS_MARCA.join(', ')}.`);
  const antes = await buscarPorCodigo(ctx, 'v_visitas', id);
  if (!antes) return u.error(`No existe la visita ${id}.`);
  await ctx.c.query(`UPDATE visitas SET estado = $2, extra = extra || $3::jsonb WHERE codigo = $1`, [antes.id, ADB[e], JSON.stringify({ marcada_en: u.ahoraIso() })]);
  const item = await buscarPorCodigo(ctx, 'v_visitas', id);
  const hora = u.ahora().hora;
  const txt: Record<string, string> = {
    'ingresó': `✅ Tu visita ${item.nombre_visita} (${item.id}) ingresó a las ${hora}.`,
    'no_llegó': `ℹ️ Tu visita ${item.nombre_visita} (${item.id}) quedó marcada como "no llegó".`,
    'rechazada': `⛔ La caseta no dejó ingresar a ${item.nombre_visita} (${item.id}). Si es un error, avísame y lo coordino.`,
  };
  if (item.telefono) await ctx.enviar(item.telefono, txt[e]);
  return u.ok(item);
}

// Deja la autorización pendiente de la unidad (si ya había una, se reemplaza por la nueva)
async function dejarPendiente(ctx: Ctx, unidad: string, visitaUuid: string, telExt: string | null) {
  await ctx.c.query('DELETE FROM autorizaciones_pendientes WHERE unidad_id = (SELECT id FROM unidades WHERE codigo = $1)', [unidad]);
  await ctx.c.query(
    `INSERT INTO autorizaciones_pendientes (condominio_id, unidad_id, visita_id, telefono_externo)
     VALUES (app_condominio(), (SELECT id FROM unidades WHERE codigo = $1), $2, $3)`, [unidad, visitaUuid, telExt]);
}

// Caseta reporta a alguien que no fue anunciado: se pregunta a la unidad y queda pendiente
export async function visitaNoAnunciada(ctx: Ctx, { nombre, unidad }: any = {}) {
  if (!nombre || !String(nombre).trim()) return u.error('Indica el nombre de la persona.');
  const uc = buscarUnidad(ctx, unidad);
  if (!uc) return u.error(`No encontré la unidad "${unidad}".`);
  const tit: any = (uc.residentes || [])[0] || {};
  const { rows } = await ctx.c.query(INSERT, [uc.id, tit.telefono || null, String(nombre).trim(), null, null, u.hoy(), u.ahora().hora,
    'no_anunciada', null, null, 'esperando_autorizacion', '{}']);
  await dejarPendiente(ctx, uc.id, rows[0].id, null);
  const visita = await buscarPorCodigo(ctx, 'v_visitas', rows[0].codigo);
  for (const r of uc.residentes || []) {
    await ctx.enviar(r.telefono, `🔔 En caseta está ${visita.nombre_visita} y dice que va a tu casa (${uc.id}). ¿Autorizas su ingreso? Responde sí o no.`);
  }
  return u.ok({ ...visita, pendiente: true });
}

// v2: un externo (repartidor, visita) escribe directo al bot. Se pregunta al residente y,
// al responder, se avisa a caseta y al externo. Al externo no se le devuelven datos del residente.
export async function visitaNoAnunciadaExterno(ctx: Ctx, { telefono, nombre, unidad, motivo }: any = {}) {
  if (!nombre || !String(nombre).trim()) return u.error('Indica tu nombre (y empresa si corresponde).');
  const uc = buscarUnidad(ctx, unidad);
  if (!uc) return u.error(`No encontré la unidad "${unidad}". Indica manzana/torre y número de casa.`);
  const telExt = telefono ? u.normalizarTelefono(telefono) : null;
  const tit: any = (uc.residentes || [])[0] || {};
  const mot = motivo ? String(motivo).trim() : null;
  const { rows } = await ctx.c.query(INSERT, [uc.id, tit.telefono || null, String(nombre).trim(), null, null, u.hoy(), u.ahora().hora,
    'no_anunciada', null, mot, 'esperando_autorizacion', JSON.stringify({ telefono_externo: telExt })]);
  await dejarPendiente(ctx, uc.id, rows[0].id, telExt);
  const visita = await buscarPorCodigo(ctx, 'v_visitas', rows[0].codigo);
  for (const r of uc.residentes || []) {
    await ctx.enviar(r.telefono, `🔔 ${visita.nombre_visita}${mot ? ` (${mot})` : ''} dice que va a tu casa (${uc.id}) (${visita.id}). ¿Autorizas su ingreso? Responde sí o no.`);
  }
  return u.ok({ id: visita.id, unidad: uc.id, nombre_visita: visita.nombre_visita, estado: visita.estado, pendiente: true });
}

// El residente responde; avisa a caseta (y al externo si la visita la inició él)
export async function responderAutorizacion(ctx: Ctx, telefono: string, autoriza: any) {
  const quien: any = await residenteDe(ctx, telefono);
  if (!quien.ok) return quien;
  // DELETE ... RETURNING es atómico: si dos familiares responden a la vez, solo uno se lleva la pendiente
  const { rows } = await ctx.c.query(
    `DELETE FROM autorizaciones_pendientes WHERE unidad_id = (SELECT id FROM unidades WHERE codigo = $1) RETURNING visita_id, telefono_externo`, [quien.data.unidad]);
  if (!rows[0]) return u.error('No hay ninguna visita esperando tu autorización.');
  const pend = rows[0];
  const si = autoriza === true || u.normalizar(autoriza) === 'si' || autoriza === 'true';
  const { rows: vs } = await ctx.c.query(
    `UPDATE visitas SET estado = $2, extra = extra || $3::jsonb WHERE id = $1 RETURNING codigo, nombre_visita`,
    [pend.visita_id, si ? 'ingreso' : 'rechazada', JSON.stringify({ autorizada_por: quien.data.nombre, marcada_en: u.ahoraIso() })]);
  const v = vs[0];
  await avisarTema(ctx, 'visitas', si
    ? `✅ ${quien.data.unidad} AUTORIZA el ingreso de ${v.nombre_visita} (${v.codigo}). Puede pasar.`
    : `⛔ ${quien.data.unidad} NO autoriza el ingreso de ${v.nombre_visita} (${v.codigo}).`);
  if (pend.telefono_externo) {
    await ctx.enviar(pend.telefono_externo, si
      ? `✅ Tu ingreso a ${quien.data.unidad} fue autorizado (${v.codigo}). Preséntate en caseta con tu carnet.`
      : `⛔ El residente de ${quien.data.unidad} no autorizó el ingreso (${v.codigo}). Si es un error, coordina directamente con quien te hizo el pedido.`);
  }
  return u.ok({ visita_id: v.codigo, nombre: v.nombre_visita, unidad: quien.data.unidad, autoriza: si, estado: si ? 'ingresó' : 'rechazada' });
}
