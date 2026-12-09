// Cola de ENTRADA: cada mensaje que llega (webhook de WhatsApp o simulador) se guarda en `mensajes`
// y un grupo de workers los procesa con estas garantías:
//  · Orden por teléfono: no se toma un mensaje si hay uno anterior del mismo teléfono sin terminar
//    (dos mensajes seguidos de una persona se responden en orden, aunque haya muchos workers).
//  · Mucha concurrencia entre teléfonos distintos: cada worker toma uno distinto (FOR UPDATE SKIP LOCKED).
//  · Un mensaje se procesa una sola vez; si el servidor se cae, vuelve a la cola (máx. 3 intentos).
//  · Si WhatsApp reenvía el mismo mensaje (mismo wa_message_id), se descarta.
import type { Pool } from 'pg';
import { enCondominio } from '../../db/conexion.ts';
import { obtenerPool } from '../bd.ts';
import { conDominio } from '../contexto.ts';
import { normalizarTelefono } from '../util.ts';
import { comoWorker, crearDespertador } from './cola.ts';
import type { HandleWorker } from './cola.ts';
import { manejarMensaje } from '../ia/router.ts';
import type { MensajeEntrante } from '../ia/router.ts';

const despertador = crearDespertador();
const MAX_INTENTOS = () => Number(process.env.ENTRADA_MAX_INTENTOS) || 3;
const LEASE_S = () => Number(process.env.ENTRADA_LEASE_S) || 180;      // pasado este tiempo, un "procesando" se considera colgado
const SONDEO_MS = () => Number(process.env.COLA_SONDEO_MS) || 500;

export async function encolarMensaje(
  cond: string, p: { telefono: string; texto: string; waMessageId?: string | null; tipo?: string; estado?: 'pendiente' | 'hecho' }, pool: Pool = obtenerPool(),
): Promise<{ id: number | null; duplicado: boolean }> {
  const r = await enCondominio(pool, cond, async (c) => {
    const { rows } = await c.query(
      `INSERT INTO mensajes (condominio_id, telefono, direccion, texto, tipo, wa_message_id, estado_proceso)
       VALUES (app_condominio(), $1, 'entrante', $2, $3, $4, $5)
       ON CONFLICT (wa_message_id) WHERE wa_message_id IS NOT NULL DO NOTHING RETURNING id`,
      [normalizarTelefono(p.telefono), p.texto, p.tipo || 'texto', p.waMessageId || null, p.estado || 'pendiente']);
    return rows[0] ? { id: rows[0].id as number, duplicado: false } : { id: null, duplicado: true };
  });
  if (!r.duplicado && (p.estado || 'pendiente') === 'pendiente') despertador.despertar();
  return r;
}

// Toma el siguiente mensaje que se puede procesar ya, o null.
export async function reclamar(pool: Pool): Promise<(MensajeEntrante & { intentos: number }) | null> {
  return comoWorker(pool, async (c) => {
    const { rows } = await c.query(
      `UPDATE mensajes SET estado_proceso = 'procesando', reclamado_en = now(), intentos = intentos + 1
       WHERE id = (
         SELECT m.id FROM mensajes m
         WHERE m.direccion = 'entrante'
           AND (m.estado_proceso = 'pendiente'
                OR (m.estado_proceso = 'procesando' AND m.reclamado_en < now() - make_interval(secs => $1) AND m.intentos < $2))
           AND NOT EXISTS (
             SELECT 1 FROM mensajes p
             WHERE p.condominio_id = m.condominio_id AND p.telefono = m.telefono AND p.direccion = 'entrante'
               AND p.id < m.id AND p.estado_proceso IN ('pendiente', 'procesando'))
         ORDER BY m.id LIMIT 1
         FOR UPDATE SKIP LOCKED)
       RETURNING id, condominio_id, telefono, texto, intentos`, [LEASE_S(), MAX_INTENTOS()]);
    return rows[0] || null;
  });
}

// Mensajes que se colgaron y ya gastaron sus intentos → fallido (y se avisa a la persona).
export async function cerrarColgados(pool: Pool): Promise<number> {
  const filas = await comoWorker(pool, async (c) => (await c.query(
    `UPDATE mensajes SET estado_proceso = 'fallido', error = coalesce(error, 'el servidor se detuvo mientras lo procesaba')
     WHERE direccion = 'entrante' AND estado_proceso = 'procesando' AND reclamado_en < now() - make_interval(secs => $1) AND intentos >= $2
     RETURNING id, condominio_id, telefono`, [LEASE_S(), MAX_INTENTOS()])).rows);
  for (const f of filas) await avisarFallo(f, pool);
  return filas.length;
}

const TEXTO_FALLO = '⚠️ Tuve un problema para procesar tu mensaje. Intenta de nuevo en un momento o escribe "quiero hablar con el administrador".';
async function avisarFallo(m: { condominio_id: string; telefono: string }, pool: Pool) {
  try {
    await conDominio(m.condominio_id, (ctx) => ctx.enviar(m.telefono, TEXTO_FALLO), pool);
  } catch (e: any) {
    console.error('[entrada] no pude avisar del fallo:', e.message);
  }
}

async function registrarFallo(m: MensajeEntrante & { intentos: number }, e: any, pool: Pool) {
  console.error(`[entrada] mensaje ${m.id} falló (intento ${m.intentos}):`, e && e.message);
  const final = m.intentos >= MAX_INTENTOS();
  await comoWorker(pool, (c) => c.query(
    `UPDATE mensajes SET estado_proceso = $2, error = $3 WHERE id = $1`,
    [m.id, final ? 'fallido' : 'pendiente', String((e && e.message) || e).slice(0, 500)]));
  if (final) await avisarFallo(m, pool);
  else await new Promise((r) => setTimeout(r, 200 * 2 ** m.intentos));
}

export interface OpcionesEntrada { pool?: Pool; concurrencia?: number }

export function iniciarWorkerEntrada({ pool = obtenerPool(), concurrencia = Number(process.env.WORKERS_ENTRADA) || 30 }: OpcionesEntrada = {}): HandleWorker & { activos(): number } {
  let parar = false;
  let ocupados = 0;
  let ultimoBarrido = 0;
  const lazos: Promise<void>[] = [];
  for (let i = 0; i < concurrencia; i++) {
    lazos.push((async () => {
      while (!parar) {
        let m: Awaited<ReturnType<typeof reclamar>> = null;
        try {
          m = await reclamar(pool);
        } catch (e: any) {
          console.error('[entrada] no pude tomar un mensaje:', e.message || e.code || (e.errors && e.errors[0] && (e.errors[0].code || e.errors[0].message)) || e);
          await despertador.esperar(1000);
          continue;
        }
        if (!m) {
          if (i === 0 && Date.now() - ultimoBarrido > 10_000) {
            ultimoBarrido = Date.now();
            await cerrarColgados(pool).catch((e) => console.error('[entrada] barrido:', e.message));
          }
          await despertador.esperar(SONDEO_MS());
          continue;
        }
        ocupados++;
        try {
          await manejarMensaje(m, pool);
        } catch (e) {
          await registrarFallo(m, e, pool).catch((e2) => console.error('[entrada] no pude registrar el fallo:', e2.message));
        } finally {
          ocupados--;
        }
        despertador.despertar();   // quizá el siguiente mensaje del mismo teléfono ya se puede tomar
      }
    })());
  }
  return {
    activos: () => ocupados,
    async detener() { parar = true; despertador.despertar(); await Promise.all(lazos); },
  };
}

export const despertarEntrada = () => despertador.despertar();
