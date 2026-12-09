// Pedidos al guardia (taxi, favores)
import type { Ctx } from '../contexto.ts';
import * as u from '../util.ts';
import { avisarTema, buscarPorCodigo, residenteDe } from './base.ts';

// 'PG-n', avisa a caseta
export async function pedidoGuardia(ctx: Ctx, { telefono, texto }: any = {}) {
  const quien: any = await residenteDe(ctx, telefono);
  if (!quien.ok) return quien;
  if (!texto || !String(texto).trim()) return u.error('Indica qué necesitas de la caseta.');
  const { rows } = await ctx.c.query(
    `INSERT INTO pedidos (condominio_id, codigo, unidad_id, persona_id, texto, estado)
     VALUES (app_condominio(), siguiente_codigo('PG'), (SELECT id FROM unidades WHERE codigo = $1), (SELECT id FROM personas WHERE telefono = $2), $3, 'pendiente')
     RETURNING codigo`, [quien.data.unidad, quien.data.telefono, String(texto).trim()]);
  const pedido = await buscarPorCodigo(ctx, 'v_pedidos', rows[0].codigo);
  await avisarTema(ctx, 'pedidos', `🙋 Pedido ${pedido.id} · ${pedido.unidad} (${pedido.residente}) · "${pedido.texto}". Responde "listo ${pedido.id}" o "no posible ${pedido.id}".`);
  return u.ok(pedido);
}

// 'listo'|'no_posible', avisa al residente
export async function marcarPedido(ctx: Ctx, id: any, estado: any) {
  const e = u.normalizar(estado).replace(/\s+/g, '_');
  if (!['listo', 'no_posible'].includes(e)) return u.error('Estado no válido. Usa: listo, no_posible.');
  const antes = await buscarPorCodigo(ctx, 'v_pedidos', id);
  if (!antes) return u.error(`No existe el pedido ${id}.`);
  await ctx.c.query(`UPDATE pedidos SET estado = $2, extra = extra || $3::jsonb WHERE codigo = $1`, [antes.id, e, JSON.stringify({ marcado_en: u.ahoraIso() })]);
  const item = await buscarPorCodigo(ctx, 'v_pedidos', id);
  if (item.telefono) {
    await ctx.enviar(item.telefono, e === 'listo'
      ? `✅ La caseta atendió tu pedido ${item.id} ("${item.texto}").`
      : `⚠️ La caseta no pudo atender tu pedido ${item.id} ("${item.texto}"). Si quieres, te paso con la administración.`);
  }
  return u.ok(item);
}
