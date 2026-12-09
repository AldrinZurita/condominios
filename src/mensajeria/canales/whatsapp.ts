// Canal real: envía por la WhatsApp Cloud API de Meta. Se activa con CANAL_SALIDA=whatsapp.
// Variables: WHATSAPP_TOKEN (token de acceso), WHATSAPP_API_VERSION (por defecto v23.0).
// El número desde el que se envía sale de `whatsapp_numeros` (un número por condominio).
// Nota: el texto libre solo se acepta dentro de las 24 h siguientes al último mensaje de la persona;
// fuera de esa ventana Meta exige una plantilla aprobada (ver columna `plantilla` de notificaciones).
import type { PoolClient } from 'pg';
import { obtenerPool } from '../../bd.ts';
import type { Notificacion } from '../salida.ts';

export const nombre = 'whatsapp';

const numeroDe = new Map<string, string>();   // condominio_id → phone_number_id
async function phoneNumberId(cond: string): Promise<string> {
  const guardado = numeroDe.get(cond);
  if (guardado) return guardado;
  // se consulta con el usuario dueño del pool: el rol de los workers no lee esta tabla
  const { rows } = await obtenerPool().query(
    `SELECT phone_number_id FROM whatsapp_numeros WHERE condominio_id = $1 AND estado = 'activo' ORDER BY creado_en LIMIT 1`, [cond]);
  if (!rows[0]) throw new Error('El condominio no tiene un número de WhatsApp activo.');
  numeroDe.set(cond, rows[0].phone_number_id);
  return rows[0].phone_number_id;
}
export const olvidarNumeros = () => numeroDe.clear();

export async function enviar(c: PoolClient, n: Notificacion) {
  const token = process.env.WHATSAPP_TOKEN;
  if (!token) throw new Error('Falta WHATSAPP_TOKEN.');
  const texto = n.texto ?? '';
  if (!texto) throw new Error('Notificación sin texto (las plantillas aún no están implementadas).');
  const id = await phoneNumberId(n.condominio_id);
  const version = process.env.WHATSAPP_API_VERSION || 'v23.0';
  const r = await fetch(`https://graph.facebook.com/${version}/${id}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: n.telefono.replace(/^\+/, ''), type: 'text', text: { body: texto, preview_url: false } }),
    signal: AbortSignal.timeout(15_000),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = j && j.error ? j.error : {};
    throw new Error(`WhatsApp ${r.status}${e.code ? ` (código ${e.code})` : ''}: ${e.message || 'error desconocido'}`);
  }
  const waMessageId: string | null = (j.messages && j.messages[0] && j.messages[0].id) || null;
  // queda en el historial de la conversación, igual que con el simulador
  await c.query(
    `INSERT INTO mensajes (condominio_id, telefono, direccion, texto, tipo, wa_message_id) VALUES ($1, $2, 'saliente', $3, 'texto', $4)
     ON CONFLICT (wa_message_id) WHERE wa_message_id IS NOT NULL DO NOTHING`,
    [n.condominio_id, n.telefono, texto, waMessageId]);
  return { waMessageId };
}
