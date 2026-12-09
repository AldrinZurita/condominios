// Paquetes y deliveries
import type { Ctx } from '../contexto.ts';
import * as u from '../util.ts';
import { avisarTema, buscarPorCodigo, buscarUnidad, residenteDe } from './base.ts';

const INSERT = `INSERT INTO paquetes (condominio_id, codigo, unidad_id, persona_id, tipo, descripcion, estado, quien_recibe, llegada_en)
  VALUES (app_condominio(), siguiente_codigo('P'), (SELECT id FROM unidades WHERE codigo = $1), (SELECT id FROM personas WHERE telefono = $2),
          $3, $4, $5, $6, $7) RETURNING codigo`;

// 'P-n', avisa a caseta
export async function anunciarPaquete(ctx: Ctx, { telefono, tipo, descripcion }: any = {}) {
  const quien: any = await residenteDe(ctx, telefono);
  if (!quien.ok) return quien;
  const t = tipo === 'delivery' ? 'delivery' : 'paquete';
  if (tipo && !['paquete', 'delivery'].includes(tipo)) return u.error('El tipo debe ser "paquete" o "delivery".');
  const desc = String(descripcion || '').trim() || (t === 'delivery' ? 'delivery' : 'paquete');
  const { rows } = await ctx.c.query(INSERT, [quien.data.unidad, quien.data.telefono, t, desc, 'anunciado', null, null]);
  const id = rows[0].codigo;
  const paquete = await buscarPorCodigo(ctx, 'v_paquetes', id);
  const sube = (ctx.cfg.politicas || {}).delivery_sube;
  const txt = t === 'delivery'
    ? `🛵 Delivery ${id} · ${desc} · ${paquete.unidad}. ${sube ? 'Puede pasar hasta la unidad.' : 'Se recibe en caseta; avisa al residente.'} Responde "entregado ${id}" al entregarlo.`
    : `📦 Paquete ${id} · ${desc} · ${paquete.unidad}. Recíbelo en caseta y responde "entregado ${id}" cuando lo entregues.`;
  await avisarTema(ctx, 'paquetes', txt);
  return u.ok(paquete);
}

// Llegó algo a caseta para una unidad: avisa al residente
export async function llegadaPaquete(ctx: Ctx, { unidad, descripcion }: any = {}) {
  const uc = buscarUnidad(ctx, unidad);
  if (!uc) return u.error(`No encontré la unidad "${unidad}".`);
  // Si había uno anunciado para esa unidad, se actualiza; si no, se crea
  const { rows: previos } = await ctx.c.query(
    `SELECT codigo FROM paquetes WHERE unidad_id = (SELECT id FROM unidades WHERE codigo = $1) AND estado = 'anunciado'
     ORDER BY creado_en LIMIT 1 FOR UPDATE SKIP LOCKED`, [uc.id]);
  let id: string;
  if (previos[0]) {
    id = previos[0].codigo;
    await ctx.c.query(`UPDATE paquetes SET estado = 'en_caseta', llegada_en = now(), extra = extra || $2::jsonb WHERE codigo = $1`,
      [id, JSON.stringify(descripcion ? { descripcion_caseta: String(descripcion) } : {})]);
  } else {
    const r: any = (uc.residentes || [])[0] || {};
    const { rows } = await ctx.c.query(INSERT, [uc.id, r.telefono || null, 'paquete', String(descripcion || 'paquete'), 'en_caseta', 'caseta', new Date()]);
    id = rows[0].codigo;
  }
  const paquete = await buscarPorCodigo(ctx, 'v_paquetes', id);
  const dias = (ctx.cfg.politicas || {}).dias_aviso_paquete;
  const destinos = paquete.telefono ? [paquete.telefono] : (uc.residentes || []).map((r) => r.telefono);
  for (const t of destinos) {
    await ctx.enviar(t, `📦 Llegó tu ${paquete.tipo === 'delivery' ? 'delivery' : 'paquete'} (${descripcion || paquete.descripcion}) · ${paquete.id}. Está en caseta, pasa a recogerlo${dias ? ` (se guarda hasta ${dias} días)` : ''}.`);
  }
  return u.ok(paquete);
}

export async function marcarEntregado(ctx: Ctx, id: any) {
  const item = await buscarPorCodigo(ctx, 'v_paquetes', id);
  if (!item) return u.error(`No existe el paquete ${id}.`);
  // Condicional: si dos marcan a la vez, solo uno lo entrega
  const { rowCount } = await ctx.c.query(`UPDATE paquetes SET estado = 'entregado', entregado_en = now() WHERE codigo = $1 AND estado <> 'entregado'`, [item.id]);
  if (!rowCount) return u.error(`El paquete ${item.id} ya estaba entregado.`);
  const nuevo = await buscarPorCodigo(ctx, 'v_paquetes', id);
  if (nuevo.telefono) await ctx.enviar(nuevo.telefono, `✅ Tu ${nuevo.tipo} ${nuevo.id} (${nuevo.descripcion}) fue entregado a las ${u.ahora().hora}.`);
  return u.ok(nuevo);
}
