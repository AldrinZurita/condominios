// Cola de SALIDA: lo que el bot quiere enviar (respuestas, avisos a caseta/admin, comunicados) se deja en
// `notificaciones` dentro de la misma transacción que el cambio de negocio; estos workers lo entregan por un canal.
//  · Orden por teléfono (una respuesta no adelanta a otra).
//  · Reintentos con espera creciente; tras 5 intentos queda 'fallida' (visible para el panel).
//  · Varios workers a la vez sin repetir ni perder envíos (FOR UPDATE SKIP LOCKED).
import type { Pool, PoolClient } from 'pg';
import { obtenerPool } from '../bd.ts';
import { comoWorker, crearDespertador } from './cola.ts';
import type { HandleWorker } from './cola.ts';
import { registrarDespertadorSalida } from '../contexto.ts';
import * as simulador from './canales/simulador.ts';
import * as whatsapp from './canales/whatsapp.ts';

export interface Notificacion { id: number; condominio_id: string; telefono: string; texto: string | null; plantilla: string | null; parametros: any; intentos: number }

// Un canal entrega una notificación. Recibe el cliente de la transacción de envío: el canal simulador
// escribe el mensaje saliente ahí mismo (todo o nada); los canales reales hacen su llamada HTTP y devuelven el id.
export interface Canal {
  nombre: string;
  enviar(c: PoolClient, n: Notificacion): Promise<{ waMessageId?: string | null } | void>;
}

const canales: Record<string, Canal> = { simulador, whatsapp };
export const registrarCanal = (c: Canal) => { canales[c.nombre] = c; };
const canalConfigurado = () => canales[process.env.CANAL_SALIDA || 'simulador'] || simulador;

// Con CANAL_SALIDA=whatsapp, solo los teléfonos que ya escribieron por WhatsApp (tienen un mensaje con id de Meta)
// reciben por WhatsApp. Los teléfonos del simulador y del panel (sin id de Meta) siguen saliendo por el simulador,
// así la demo web y el bot real conviven en el mismo servidor. NUMEROS_WHATSAPP (lista separada por comas) fuerza
// WhatsApp para números que aún no hayan escrito.
export async function canalPara(c: PoolClient, n: Notificacion): Promise<Canal> {
  const configurado = canalConfigurado();
  if (configurado.nombre !== 'whatsapp') return configurado;
  const forzados = (process.env.NUMEROS_WHATSAPP || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (forzados.includes(n.telefono)) return configurado;
  const { rows } = await c.query(
    `SELECT 1 FROM mensajes WHERE condominio_id = $1 AND telefono = $2 AND wa_message_id IS NOT NULL LIMIT 1`,
    [n.condominio_id, n.telefono]);
  return rows.length ? configurado : simulador;
}

const despertador = crearDespertador();
registrarDespertadorSalida(() => despertador.despertar());
const MAX_INTENTOS = () => Number(process.env.SALIDA_MAX_INTENTOS) || 5;
const LEASE_S = () => Number(process.env.SALIDA_LEASE_S) || 60;
const SONDEO_MS = () => Number(process.env.COLA_SONDEO_MS) || 500;

export async function reclamar(pool: Pool): Promise<Notificacion | null> {
  return comoWorker(pool, async (c) => {
    const { rows } = await c.query(
      `UPDATE notificaciones SET estado = 'enviando', intentos = intentos + 1, proximo_intento = now() + make_interval(secs => $1)
       WHERE id = (
         SELECT n.id FROM notificaciones n
         WHERE n.estado IN ('pendiente', 'enviando') AND n.proximo_intento <= now()
           AND NOT EXISTS (
             SELECT 1 FROM notificaciones p
             WHERE p.condominio_id = n.condominio_id AND p.telefono = n.telefono
               AND p.id < n.id AND p.estado IN ('pendiente', 'enviando'))
         ORDER BY n.id LIMIT 1
         FOR UPDATE SKIP LOCKED)
       RETURNING id, condominio_id, telefono, texto, plantilla, parametros, intentos`, [LEASE_S()]);
    return rows[0] || null;
  });
}

async function entregar(n: Notificacion, pool: Pool) {
  try {
    await comoWorker(pool, async (c) => {
      const r = await (await canalPara(c, n)).enviar(c, n);
      await c.query(
        `UPDATE notificaciones SET estado = 'enviada', enviada_en = now(), error = NULL, wa_message_id = $2 WHERE id = $1`,
        [n.id, (r && r.waMessageId) || null]);
    });
  } catch (e: any) {
    const final = n.intentos >= MAX_INTENTOS();
    const espera = Math.min(300, Number(process.env.SALIDA_BACKOFF_S ?? 1) * 2 ** n.intentos);   // 2, 4, 8, 16 s…
    console.error(`[salida] notificación ${n.id} falló (intento ${n.intentos}):`, e.message);
    await comoWorker(pool, (c) => c.query(
      `UPDATE notificaciones SET estado = $2, error = $3, proximo_intento = now() + make_interval(secs => $4) WHERE id = $1`,
      [n.id, final ? 'fallida' : 'pendiente', String(e.message).slice(0, 500), espera]));
  }
}

export function iniciarWorkerSalida({ pool = obtenerPool(), concurrencia = Number(process.env.WORKERS_SALIDA) || 4 }: { pool?: Pool; concurrencia?: number } = {}): HandleWorker {
  let parar = false;
  const lazos: Promise<void>[] = [];
  for (let i = 0; i < concurrencia; i++) {
    lazos.push((async () => {
      while (!parar) {
        let n: Notificacion | null = null;
        try {
          n = await reclamar(pool);
        } catch (e: any) {
          console.error('[salida] no pude tomar una notificación:', e.message || e.code || (e.errors && e.errors[0] && (e.errors[0].code || e.errors[0].message)) || e);
          await despertador.esperar(1000);
          continue;
        }
        if (!n) { await despertador.esperar(SONDEO_MS()); continue; }
        await entregar(n, pool);
        despertador.despertar();
      }
    })());
  }
  return { async detener() { parar = true; despertador.despertar(); await Promise.all(lazos); } };
}
