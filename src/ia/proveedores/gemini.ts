// Proveedor Gemini con el SDK oficial @google/genai (API generateContent + function calling).
// - Funciones: config.tools = [{ functionDeclarations: [{ name, description, parametersJsonSchema }] }]
// - Llamadas: response.functionCalls → [{ id, name, args }]
// - Resultados: turno role 'user' con parts [{ functionResponse: { id, name, response } }]
// - Gemini 3 exige devolver las "thought signatures": por eso reenviamos el contenido
//   del modelo tal cual llegó (campo `crudo`, marcado con proveedor:'gemini').
import { errorLLM } from '../llm.ts';

const MODELO_DEFECTO = 'gemini-3.5-flash';
const ID_LOCAL = 'local-';

let cliente: any = null;
let claveCliente: string | null = null;

async function obtenerCliente() {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) throw errorLLM('SIN_CLAVE', 'Falta GEMINI_API_KEY');
  if (!cliente || claveCliente !== apiKey) {
    const { GoogleGenAI } = await import('@google/genai'); // perezoso: no se carga si no hay clave
    cliente = new GoogleGenAI({ apiKey });
    claveCliente = apiKey;
  }
  return cliente;
}

export const modelo = () => (process.env.GEMINI_MODEL || '').trim() || MODELO_DEFECTO;

// formato neutral → contents de Gemini
export function aContents(mensajes: any[]) {
  const contents: any[] = [];
  for (const m of mensajes) {
    if (m.rol === 'usuario') {
      contents.push({ role: 'user', parts: [{ text: String(m.texto || '') }] });
    } else if (m.rol === 'asistente') {
      if (m.crudo && m.crudo.proveedor === 'gemini' && Array.isArray(m.crudo.parts)) {
        contents.push({ role: 'model', parts: m.crudo.parts }); // conserva thoughtSignature
        continue;
      }
      const parts: any[] = [];
      if (m.texto) parts.push({ text: m.texto });
      for (const l of m.llamadas || []) {
        const fc: any = { name: l.nombre, args: l.args || {} };
        if (l.id && !String(l.id).startsWith(ID_LOCAL)) fc.id = l.id;
        parts.push({ functionCall: fc });
      }
      if (parts.length) contents.push({ role: 'model', parts });
    } else if (m.rol === 'herramienta') {
      const parts = (m.resultados || []).map((r: any) => {
        const res = r.resultado || {};
        const fr: any = {
          name: r.nombre,
          // Gemini: clave "output" para el resultado y "error" para errores
          response: res.ok === false ? { error: res.error || 'error' } : { output: res.ok === true ? (res.data ?? null) : res },
        };
        if (r.id && !String(r.id).startsWith(ID_LOCAL)) fr.id = r.id;
        return { functionResponse: fr };
      });
      if (parts.length) contents.push({ role: 'user', parts });
    }
  }
  return contents;
}

export function traducirError(e: any) {
  if (e && e.codigo) return e;
  const status = Number(e && (e.status || e.code));
  const msg = String((e && e.message) || e);
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg)) return errorLLM('CUOTA', msg, e);
  if (status === 503 || /UNAVAILABLE|overloaded/i.test(msg)) return errorLLM('SATURADO', msg, e);
  if (status === 401 || status === 403 || /API_KEY_INVALID|API key not valid|PERMISSION_DENIED/i.test(msg)) return errorLLM('CLAVE_INVALIDA', msg, e);
  return errorLLM('OTRO', msg, e);
}

export async function generar({ system, mensajes, herramientas = [] }: any) {
  const ai = await obtenerCliente();
  const config: any = { systemInstruction: system };
  if (herramientas.length) {
    config.tools = [{ functionDeclarations: herramientas.map((h: any) => ({ name: h.nombre, description: h.descripcion, parametersJsonSchema: h.parametros })) }];
  }
  let resp: any;
  try {
    resp = await ai.models.generateContent({ model: modelo(), contents: aContents(mensajes), config });
  } catch (e) {
    throw traducirError(e);
  }
  const contenido = resp && resp.candidates && resp.candidates[0] && resp.candidates[0].content;
  const parts: any[] = (contenido && contenido.parts) || [];
  const texto = parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('').trim();
  let n = 0;
  const llamadas = (resp.functionCalls || []).map((fc: any) => ({ id: fc.id || `${ID_LOCAL}${n++}`, nombre: fc.name, args: fc.args || {} }));
  const um = resp.usageMetadata || {};
  return {
    texto, llamadas, crudo: contenido ? { proveedor: 'gemini', parts: contenido.parts } : undefined,
    uso: { entrada: (um.promptTokenCount || 0) - (um.cachedContentTokenCount || 0), salida: (um.candidatesTokenCount || 0) + (um.thoughtsTokenCount || 0), cache: um.cachedContentTokenCount || 0 },
    modelo: modelo(),
  };
}
