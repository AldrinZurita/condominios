// Proveedor Claude con el SDK oficial @anthropic-ai/sdk (Messages API + tool use).
//   ANTHROPIC_API_KEY   clave de la consola de Anthropic (obligatoria)
//   ANTHROPIC_MODEL     modelo (por defecto claude-haiku-5-5)
//   ANTHROPIC_EFFORT    low | medium | high (por defecto medium: cuánto "piensa" antes de responder)
//   ANTHROPIC_TIMEOUT_MS  tiempo máximo por llamada (por defecto 45000)
//   ANTHROPIC_CACHE=0   apaga el caché de prompt (por defecto activo)
//   ANTHROPIC_BASE_URL  solo para pruebas con un servidor falso
//
// Notas de la API de Claude Haiku 5.5 que este archivo respeta:
//  - El razonamiento (adaptive thinking) viene activado por defecto. Los bloques `thinking` de una respuesta con
//    llamadas a herramientas deben devolverse SIN CAMBIOS en la siguiente vuelta: por eso guardamos todo el contenido
//    original en `crudo` y lo reenviamos tal cual. No se envían temperature/top_p/top_k (dan error 400) ni prefill.
//  - Lo que viene del historial (texto plano de la base de datos) no tiene bloques de razonamiento: es lo normal.
import { errorLLM } from '../llm.ts';

const MODELO_DEFECTO = 'claude-haiku-5-5';
const MAX_TOKENS = 4096;   // el razonamiento también cuenta; las respuestas de WhatsApp son cortas
const TEXTO_RECHAZO = 'Lo siento, con eso no te puedo ayudar. Si necesitas algo del condominio (reservas, visitas, paquetes, reclamos), cuéntame.';

let cliente: any = null;
let claveCliente = '';

async function obtenerCliente() {
  const apiKey = (process.env.ANTHROPIC_API_KEY || '').trim();
  if (!apiKey) throw errorLLM('SIN_CLAVE', 'Falta ANTHROPIC_API_KEY');
  const baseURL = (process.env.ANTHROPIC_BASE_URL || '').trim() || undefined;
  const timeout = Number(process.env.ANTHROPIC_TIMEOUT_MS) || 45_000;
  const llave = `${apiKey}|${baseURL}|${timeout}`;
  if (!cliente || claveCliente !== llave) {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');   // perezoso: no se carga si no se usa
    // maxRetries 1: los reintentos largos los maneja llm.ts (con cambio de proveedor)
    cliente = new Anthropic({ apiKey, baseURL, timeout, maxRetries: 1 });
    claveCliente = llave;
  }
  return cliente;
}

export const modelo = () => (process.env.ANTHROPIC_MODEL || '').trim() || MODELO_DEFECTO;
const esfuerzo = () => {
  const e = (process.env.ANTHROPIC_EFFORT || '').trim().toLowerCase();
  return ['low', 'medium', 'high'].includes(e) ? e : 'medium';
};

// La API acepta ids de herramienta con letras, números, _ y -. Otros proveedores pueden generar otros.
const idSeguro = (id: string) => String(id).replace(/[^a-zA-Z0-9_-]/g, '_');

// formato neutral → messages de Anthropic
export function aMessages(mensajes: any[]) {
  const out: any[] = [];
  for (const m of mensajes) {
    if (m.rol === 'usuario') {
      out.push({ role: 'user', content: String(m.texto || '') });
    } else if (m.rol === 'asistente') {
      if (m.crudo && m.crudo.proveedor === 'anthropic' && Array.isArray(m.crudo.content)) {
        out.push({ role: 'assistant', content: m.crudo.content });   // incluye los bloques de razonamiento, sin tocar
        continue;
      }
      const content: any[] = [];
      if (m.texto) content.push({ type: 'text', text: m.texto });
      for (const l of m.llamadas || []) content.push({ type: 'tool_use', id: idSeguro(l.id), name: l.nombre, input: l.args || {} });
      if (content.length) out.push({ role: 'assistant', content });
    } else if (m.rol === 'herramienta') {
      const content = (m.resultados || []).map((r: any) => {
        const res = r.resultado || {};
        const error = res.ok === false;
        return {
          type: 'tool_result',
          tool_use_id: idSeguro(r.id),
          content: JSON.stringify(error ? { error: res.error || 'error' } : res.ok === true ? (res.data ?? null) : res),
          ...(error ? { is_error: true } : {}),
        };
      });
      if (content.length) out.push({ role: 'user', content });   // todos los resultados juntos, en UN mensaje
    }
  }
  return out;
}

export function traducirError(e: any) {
  if (e && e.codigo) return e;
  const status = Number(e && e.status);
  const msg = String((e && e.message) || e);
  if (status === 429) return errorLLM('CUOTA', msg, e);
  if (status === 529 || status === 503 || status === 500 || status === 502 || status === 504) return errorLLM('SATURADO', msg, e);
  if (status === 401 || status === 403) return errorLLM('CLAVE_INVALIDA', msg, e);
  // El crédito prepagado agotado llega como 400 "Your credit balance is too low..."
  if (status === 400 && /credit balance|billing|plans? & billing/i.test(msg)) return errorLLM('SIN_SALDO', msg, e);
  // Sin respuesta (red caída, tiempo agotado): se reintenta como saturación
  if (!status && /timed? ?out|ECONN|ENOTFOUND|EAI_AGAIN|Connection error|fetch failed/i.test(msg + String(e && e.name))) return errorLLM('SATURADO', msg, e);
  return errorLLM('OTRO', msg, e);
}

export async function generar({ system, mensajes, herramientas = [] }: any) {
  const ai = await obtenerCliente();
  const peticion: any = {
    model: modelo(),
    max_tokens: MAX_TOKENS,
    system,
    messages: aMessages(mensajes),
    output_config: { effort: esfuerzo() },
  };
  if (process.env.ANTHROPIC_CACHE !== '0') peticion.cache_control = { type: 'ephemeral' };
  if (herramientas.length) peticion.tools = herramientas.map((h: any) => ({ name: h.nombre, description: h.descripcion, input_schema: h.parametros }));

  let resp: any;
  try {
    resp = await ai.messages.create(peticion);
  } catch (e) {
    throw traducirError(e);
  }

  const bloques: any[] = resp.content || [];
  const u = resp.usage || {};
  const uso = {
    entrada: u.input_tokens || 0,                       // tokens nuevos, sin caché
    salida: u.output_tokens || 0,                       // incluye el razonamiento
    cache: u.cache_read_input_tokens || 0,
    escritura: u.cache_creation_input_tokens || 0,
  };
  // Rechazo por las reglas de seguridad del modelo: no hay respaldo automático; se responde con amabilidad.
  if (resp.stop_reason === 'refusal') {
    return { texto: TEXTO_RECHAZO, llamadas: [], uso, modelo: resp.model || modelo() };
  }
  if (resp.stop_reason === 'max_tokens') console.warn('[anthropic] respuesta cortada por max_tokens');
  const texto = bloques.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  const llamadas = bloques.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, nombre: b.name, args: b.input || {} }));
  return { texto, llamadas, crudo: { proveedor: 'anthropic', content: bloques }, uso, modelo: resp.model || modelo() };
}
