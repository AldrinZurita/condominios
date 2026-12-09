// Comunicados masivos a residentes
import type { Ctx } from '../contexto.ts';
import * as u from '../util.ts';
import { buscarPorCodigo } from './base.ts';

// filtro opcional: primer segmento del id de unidad ("Mz 1", "Torre A")
export async function enviarComunicado(ctx: Ctx, { texto, filtro }: any = {}) {
  if (!texto || !String(texto).trim()) return u.error('El comunicado no tiene texto.');
  const cfg = ctx.cfg;
  const compacto = (s: any) => u.normalizar(s).replace(/[^a-z0-9]/g, '');
  const f = filtro ? compacto(filtro) : '';
  const unidades = (cfg.unidades || []).filter((un) => !f || compacto(String(un.id).split(' - ')[0]) === f || compacto(un.id) === f);
  if (f && !unidades.length) return u.error(`Ninguna unidad coincide con "${filtro}".`);
  const telefonos = [...new Set(unidades.flatMap((un) => (un.residentes || []).map((r) => u.normalizarTelefono(r.telefono))))];

  const { rows } = await ctx.c.query(
    `INSERT INTO comunicados (condominio_id, codigo, texto, filtro, destinatarios)
     VALUES (app_condominio(), siguiente_codigo('C'), $1, $2, $3) RETURNING codigo`, [String(texto).trim(), filtro || null, telefonos.length]);
  const com = await buscarPorCodigo(ctx, 'v_comunicados', rows[0].codigo);
  await ctx.enviarMuchos(telefonos, `📢 Comunicado de ${cfg.condominio.nombre}:\n${com.texto}`);
  return u.ok({ id: com.id, enviados: telefonos.length, comunicado: com });
}
