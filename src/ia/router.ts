// Procesa UN mensaje entrante ya guardado: identificar → límite por residente → comandos rápidos → agente → respuesta.
// Enfoque v2: TODOS son atendidos por el agente, incluso los números no registrados (rol 'externo').
// La respuesta se deja en la bandeja de salida y el mensaje se marca como hecho en UNA transacción:
// si el servidor se cae a mitad, el mensaje se reintenta y nunca se responde dos veces.
import type { Pool } from 'pg';
import { conDominio } from '../contexto.ts';
import { crearDominio } from '../dominio/index.ts';
import * as comandos from './comandos.ts';
import * as agente from './agente.ts';
import { estadoDe } from '../mensajeria/estado.ts';

export interface MensajeEntrante { id: number; condominio_id: string; telefono: string; texto: string }

const LIMITE_HORA_DEFECTO = 60;

async function cerrar(cond: string, m: MensajeEntrante, rol: string | null, respuesta: string | null, pool?: Pool) {
  await conDominio(cond, async (ctx) => {
    if (respuesta) await ctx.enviar(m.telefono, respuesta);
    await ctx.c.query(
      `UPDATE mensajes SET estado_proceso = 'hecho', procesado_en = now(), error = NULL, rol = coalesce($2, rol) WHERE id = $1`, [m.id, rol]);
  }, pool);
}

export async function manejarMensaje(m: MensajeEntrante, pool?: Pool): Promise<void> {
  const cond = m.condominio_id;
  const d = crearDominio(cond, pool);
  const ident = (await d.identificar(m.telefono)) || { rol: 'externo', nombre: null, unidad: null };

  // Límite por persona: protege el gasto de IA de un número que escribe sin parar (o de un bot).
  // Solo aplica a residentes y externos; caseta y administración nunca se bloquean.
  if (ident.rol === 'residente' || ident.rol === 'externo') {
    const cfg = await d.getConfig();
    const limite = Number(cfg.politicas?.max_mensajes_hora) || LIMITE_HORA_DEFECTO;
    const n = await conDominio(cond, async (ctx) => {
      const { rows } = await ctx.c.query(
        `SELECT count(*)::int AS n FROM mensajes WHERE telefono = $1 AND direccion = 'entrante' AND id <= $2 AND creado_en > now() - interval '1 hour'`,
        [m.telefono, m.id]);
      return rows[0].n as number;
    }, pool);
    if (n > limite) {
      // un solo aviso al pasarse (n = limite + 1); los siguientes se descartan en silencio
      const aviso = n === limite + 1
        ? '⏳ Me escribiste muchos mensajes en poco tiempo. Para poder atender a todos, espera un rato y vuelve a escribirme. Si es una emergencia, llama a la caseta.'
        : null;
      await cerrar(cond, m, ident.rol, aviso, pool);
      return;
    }
  }

  const respuestaComando = await comandos.intentar({
    telefono: m.telefono, texto: m.texto, rol: ident.rol, d, estado: estadoDe(cond, m.telefono, pool),
  });
  if (respuestaComando) {
    await cerrar(cond, m, ident.rol, respuestaComando, pool);
    return;
  }

  const respuesta = await agente.responder({ cond, d, telefono: m.telefono, texto: m.texto, ident, mensajeId: m.id, pool });
  await cerrar(cond, m, ident.rol, respuesta, pool);
}
