// Agente: bucle de function calling usando solo llm.ts (independiente del proveedor).
import { conDominio } from '../contexto.ts';
import * as llm from './llm.ts';
import * as herramientas from './herramientas.ts';
import * as prompt from './prompt.ts';

export const MAX_VUELTAS = 6;
const LIMITE_HISTORIAL = 20;

export const MENSAJES_ERROR: Record<string, string> = {
  SIN_CLAVE:
    '⚠️ El asistente con IA no está configurado todavía (falta la clave del proveedor de IA en .env). Mientras tanto, la caseta y la administración pueden usar comandos rápidos (escribe "ayuda").',
  CLAVE_INVALIDA: '⚠️ La clave de la IA no es válida. Avísale al administrador del sistema para revisar la clave del proveedor.',
  CUOTA: '⏳ Estoy atendiendo muchas consultas en este momento. Dame un minuto y vuelve a escribirme, por favor 🙏',
  SATURADO: '⏳ El servicio de IA está saturado ahora mismo. Dame un minuto y vuelve a escribirme, por favor 🙏',
  SIN_SALDO: '⚠️ Tuve un problema para procesar tu mensaje. Intenta de nuevo en un momento o escribe "quiero hablar con el administrador".',
  OTRO: '⚠️ Tuve un problema para procesar tu mensaje. Intenta de nuevo en un momento o escribe "quiero hablar con el administrador".',
};

// historial [{direccion:'entrante'|'saliente', texto}] → mensajes neutrales (usuario/asistente), terminando con el texto actual
export function armarConversacion(historial: any[], texto: string) {
  const msgs: { rol: string; texto: string }[] = [];
  for (const h of historial || []) {
    const rol = h.direccion === 'entrante' ? 'usuario' : 'asistente';
    const t = String(h.texto || '').trim();
    if (!t) continue;
    const ultimo = msgs[msgs.length - 1];
    if (ultimo && ultimo.rol === rol) ultimo.texto += `\n${t}`;
    else msgs.push({ rol, texto: t });
  }
  // el mensaje actual ya está guardado al llegar; si no, se agrega
  const ultimo = msgs[msgs.length - 1];
  const actual = String(texto || '').trim();
  if (!ultimo || ultimo.rol !== 'usuario' || !ultimo.texto.endsWith(actual)) {
    if (ultimo && ultimo.rol === 'usuario') ultimo.texto += `\n${actual}`;
    else msgs.push({ rol: 'usuario', texto: actual });
  }
  while (msgs.length && msgs[0].rol !== 'usuario') msgs.shift();   // debe empezar con el usuario
  return msgs;
}

async function leerHistorial(cond: string, telefono: string, mensajeId: number | null, pool?: any) {
  return conDominio(cond, async (ctx) => {
    const { rows } = await ctx.c.query(
      `SELECT direccion, texto FROM (
         SELECT id, direccion, texto FROM mensajes WHERE telefono = $1 AND ($2::bigint IS NULL OR id <= $2) ORDER BY id DESC LIMIT $3
       ) t ORDER BY id`, [telefono, mensajeId, LIMITE_HISTORIAL]);
    return rows;
  }, pool);
}

export async function responder({ cond, d, telefono, texto, ident, mensajeId = null, pool }: {
  cond: string; d: any; telefono: string; texto: string; ident: any; mensajeId?: number | null; pool?: any;
}): Promise<string> {
  let historial: any[] = [];
  try {
    historial = await leerHistorial(cond, telefono, mensajeId, pool);
  } catch (e: any) {
    console.error('[ia/agente] no pude leer el historial:', e.message);
  }
  const cfg = await d.getConfig();
  const ctx = { telefono, rol: ident.rol, d };
  const system = prompt.construir(ident, cfg, new Date());
  const defs = herramientas.paraRol(ident.rol);
  const mensajes: any[] = armarConversacion(historial, texto);
  const meta = { cond, mensajeId };

  try {
    for (let vuelta = 0; vuelta < MAX_VUELTAS; vuelta++) {
      const r = await llm.generar({ system, mensajes, herramientas: defs }, meta);
      if (!r.llamadas.length) {
        return r.texto || '🤔 No te entendí bien. ¿Me lo puedes contar de otra forma, con un poco más de detalle?';
      }
      mensajes.push({ rol: 'asistente', texto: r.texto, llamadas: r.llamadas, crudo: r.crudo });
      const resultados = [];
      for (const l of r.llamadas) resultados.push({ id: l.id, nombre: l.nombre, resultado: await herramientas.ejecutar(l.nombre, l.args, ctx) });
      mensajes.push({ rol: 'herramienta', resultados });
    }
    console.warn(`[ia/agente] se alcanzó el máximo de ${MAX_VUELTAS} vueltas para ${telefono}`);
    return '🤔 Me enredé con tu pedido. ¿Me lo puedes decir de otra forma, paso a paso?';
  } catch (e: any) {
    const codigo = (e && e.codigo) || 'OTRO';
    if (codigo !== 'SIN_CLAVE') console.error(`[ia/agente] error LLM (${codigo}):`, e && e.message);
    return MENSAJES_ERROR[codigo] || MENSAJES_ERROR.OTRO;
  }
}
