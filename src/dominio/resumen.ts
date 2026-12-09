// v2: resumen operativo de un día para la administración y la caseta
import type { Ctx } from '../contexto.ts';
import * as u from '../util.ts';
import { listar } from './base.ts';

// reservas/visitas/técnicos son de la fecha (por defecto hoy); paquetes, tickets y derivaciones
// son los pendientes al momento de consultar.
export async function resumenDia(ctx: Ctx, fecha?: string) {
  const f = fecha || u.hoy();
  if (!u.fechaValida(f)) return u.error('La fecha debe tener el formato AAAA-MM-DD.');
  const reservas = await listar(ctx, 'v_reservas', `fecha = $1 AND estado IN ('confirmada', 'pendiente')`, [f], 'inicio');
  const visitas = await listar(ctx, 'v_visitas', `fecha = $1 AND estado NOT IN ('rechazada', 'no_llegó')`, [f], 'hora_aprox NULLS FIRST');
  const tecnicos = await listar(ctx, 'v_tecnicos', `fecha = $1 AND estado NOT IN ('no_llegó', 'cancelado')`, [f], 'desde NULLS FIRST');
  const paquetes = await listar(ctx, 'v_paquetes', `estado = 'en_caseta'`);
  const tickets = await listar(ctx, 'v_tickets', `estado <> 'resuelto'`);
  const derivaciones = await listar(ctx, 'v_derivaciones', `estado IN ('abierta', 'en_cola')`);
  return u.ok({ fecha: f, reservas, visitas, tecnicos, paquetes_en_caseta: paquetes, tickets_abiertos: tickets, derivaciones_abiertas: derivaciones });
}
