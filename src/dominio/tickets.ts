// Reclamos y mantenimiento
import type { Ctx } from '../contexto.ts';
import * as u from '../util.ts';
import { avisarRol, avisarTema, buscarPorCodigo, destinoDe, listar, residenteDe } from './base.ts';

const CATEGORIAS = ['reclamo', 'mantenimiento', 'ruido', 'seguridad', 'otro'];
const ESTADOS = ['en_proceso', 'resuelto'];

// Tema de ruteo según la categoría (ruido/seguridad en curso → caseta con copia al admin)
function temaDe(ctx: Ctx, categoria: string) {
  if (categoria === 'seguridad' || categoria === 'ruido') return 'seguridad';
  if (categoria === 'mantenimiento') return ctx.cfg.contactos.mantenimiento ? 'mantenimiento' : 'reclamos';
  return 'reclamos';
}

// 'TK-n', avisa según ruteo
export async function crearTicket(ctx: Ctx, { telefono, categoria, descripcion }: any = {}) {
  const quien: any = await residenteDe(ctx, telefono);
  if (!quien.ok) return quien;
  const cat = CATEGORIAS.includes(u.normalizar(categoria)) ? u.normalizar(categoria) : 'otro';
  if (!descripcion || !String(descripcion).trim()) return u.error('Describe el problema.');
  const tema = temaDe(ctx, cat);
  const { rol } = destinoDe(ctx, tema);
  const { rows } = await ctx.c.query(
    `INSERT INTO tickets (condominio_id, codigo, unidad_id, persona_id, categoria, descripcion, estado, asignado_a)
     VALUES (app_condominio(), siguiente_codigo('TK'), (SELECT id FROM unidades WHERE codigo = $1), (SELECT id FROM personas WHERE telefono = $2), $3, $4, 'abierto', $5)
     RETURNING codigo`, [quien.data.unidad, quien.data.telefono, cat, String(descripcion).trim(), rol]);
  const ticket = await buscarPorCodigo(ctx, 'v_tickets', rows[0].codigo);
  const emoji = ({ ruido: '🔊', seguridad: '🚨', mantenimiento: '🛠️', reclamo: '📣', otro: '📝' } as any)[cat];
  const txt = `${emoji} Ticket ${ticket.id} · ${cat} · ${ticket.unidad} (${ticket.residente}) · "${ticket.descripcion}". Responde "resuelto ${ticket.id}" cuando se resuelva.`;
  await avisarTema(ctx, tema, txt);
  // Ruido/seguridad: el admin recibe copia
  if (tema === 'seguridad' && rol !== 'admin') await avisarRol(ctx, 'admin', `(copia) ${txt}`);
  return u.ok(ticket);
}

export async function misTickets(ctx: Ctx, telefono: string) {
  const quien: any = await residenteDe(ctx, telefono);
  if (!quien.ok) return quien;
  return u.ok(await listar(ctx, 'v_tickets', 'unidad = $1', [quien.data.unidad]));
}

// 'en_proceso'|'resuelto', avisa al residente
export async function actualizarTicket(ctx: Ctx, id: any, estado: any) {
  const e = u.normalizar(estado).replace(/\s+/g, '_');
  if (!ESTADOS.includes(e)) return u.error(`Estado no válido. Usa: ${ESTADOS.join(', ')}.`);
  const antes = await buscarPorCodigo(ctx, 'v_tickets', id);
  if (!antes) return u.error(`No existe el ticket ${id}.`);
  await ctx.c.query('UPDATE tickets SET estado = $2, actualizado_en = now() WHERE codigo = $1', [antes.id, e]);
  const item = await buscarPorCodigo(ctx, 'v_tickets', id);
  if (item.telefono) {
    await ctx.enviar(item.telefono, e === 'resuelto'
      ? `✅ Tu ticket ${item.id} ("${item.descripcion}") fue marcado como resuelto. Si el problema sigue, avísame.`
      : `🛠️ Tu ticket ${item.id} ("${item.descripcion}") está en proceso.`);
  }
  return u.ok(item);
}
