// Canal de demostración: el "envío" es dejar el mensaje saliente en `mensajes`, que el simulador web va leyendo.
// Se hace dentro de la misma transacción que marca la notificación como enviada (todo o nada).
import type { PoolClient } from 'pg';
import type { Notificacion } from '../salida.ts';

export const nombre = 'simulador';

export async function enviar(c: PoolClient, n: Notificacion) {
  await c.query(
    `INSERT INTO mensajes (condominio_id, telefono, direccion, texto, tipo) VALUES ($1, $2, 'saliente', $3, 'texto')`,
    [n.condominio_id, n.telefono, n.texto ?? (n.plantilla ? `[plantilla ${n.plantilla}]` : '')]);
}
