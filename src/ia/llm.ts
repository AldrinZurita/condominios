// Adaptador neutral de LLM. Todo el código habla con este archivo, nunca con un SDK.
//
// generar({ system, mensajes, herramientas }, meta) → { texto, llamadas:[{id, nombre, args}], crudo }
//
// Formato neutral de `mensajes`:
//   { rol: 'usuario',     texto }
//   { rol: 'asistente',   texto, llamadas?: [{id, nombre, args}], crudo? }   // crudo: contenido original del proveedor
//   { rol: 'herramienta', resultados: [{ id, nombre, resultado }] }
//
// Robustez (para que el bot no se quede mudo):
//  - Varios proveedores en orden de preferencia (LLM_PROVIDERS=anthropic,gemini): si uno falla, pasa al siguiente.
//  - Reintentos con espera creciente ante límite de cuota (429) o saturación (503).
//  - Un tope de llamadas simultáneas (IA_CONCURRENCIA) para no pasarse del límite por minuto del proveedor.
//  - Cada llamada queda en uso_ia (tokens, costo, latencia, error) por condominio.
//
// Errores: el proveedor lanza un Error con `codigo`:
//   'SIN_CLAVE' · 'CUOTA' (429) · 'SATURADO' (503/529) · 'CLAVE_INVALIDA' · 'SIN_SALDO' (crédito agotado) · 'OTRO'
// Solo CUOTA y SATURADO se reintentan con el mismo proveedor; el resto pasa directo al siguiente.
import { conDominio } from './../contexto.ts';
import { costoMicroUsd } from './precios.ts';

export function errorLLM(codigo: string, mensaje: string, causa?: any) {
  const e: any = new Error(mensaje);
  e.codigo = codigo;
  if (causa) e.cause = causa;
  return e;
}

export interface ProveedorLLM {
  nombre: string;
  generar(p: { system: string; mensajes: any[]; herramientas: any[] }): Promise<{ texto: string; llamadas: any[]; crudo?: any; uso?: { entrada: number; salida: number; cache?: number; escritura?: number }; modelo?: string }>;
  modelo?: () => string;
}

let fijos: ProveedorLLM[] | null = null;       // para pruebas
const cargados = new Map<string, ProveedorLLM>();

export function nombresProveedores(): string[] {
  const lista = (process.env.LLM_PROVIDERS || process.env.LLM_PROVIDER || 'gemini').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return lista.length ? lista : ['gemini'];
}

async function cargar(nombre: string): Promise<ProveedorLLM> {
  if (!/^[a-z0-9_-]+$/.test(nombre)) throw errorLLM('OTRO', `Proveedor de IA inválido: ${nombre}`);
  let p = cargados.get(nombre);
  if (!p) {
    let mod: any;
    try {
      mod = await import(`./proveedores/${nombre}.ts`);
    } catch (e: any) {
      throw errorLLM('OTRO', `No existe el proveedor de IA "${nombre}" (src/ia/proveedores/${nombre}.ts).`, e);
    }
    p = { nombre, generar: mod.generar, modelo: mod.modelo };
    cargados.set(nombre, p);
  }
  return p;
}

// ---------- tope de llamadas simultáneas ----------
let activas = 0;
const cola: Array<() => void> = [];
const tope = () => Number(process.env.IA_CONCURRENCIA) || 20;
async function conTope<T>(fn: () => Promise<T>): Promise<T> {
  if (activas >= tope()) await new Promise<void>((r) => cola.push(r));
  activas++;
  try {
    return await fn();
  } finally {
    activas--;
    cola.shift()?.();
  }
}
export const estadoCola = () => ({ activas, esperando: cola.length });

// Cortacircuitos: un proveedor sin saldo o con clave inválida no se arregla solo en segundos; se salta unos minutos
// (en vez de fallar y gastar tiempo en cada mensaje) y se vuelve a intentar después. Si TODOS están en pausa, se prueban igual.
const pausados = new Map<string, number>();
const PAUSA_MS = () => (Number(process.env.IA_PAUSA_S) || 300) * 1000;
export const _reiniciarPausas = () => pausados.clear();

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
const reintentos = () => Number(process.env.IA_REINTENTOS ?? 2);
const backoff = (n: number) => (Number(process.env.IA_BACKOFF_MS ?? 400) * 2 ** n) * (0.75 + Math.random() * 0.5);

async function registrarUso(meta: any, prov: ProveedorLLM, r: any, ms: number, error?: any) {
  if (!meta || !meta.cond) return;
  try {
    const modelo = (r && r.modelo) || (prov.modelo && prov.modelo()) || '';
    const uso = { entrada: 0, salida: 0, cache: 0, escritura: 0, ...((r && r.uso) || {}) };
    await conDominio(meta.cond, (ctx) => ctx.c.query(
      `INSERT INTO uso_ia (condominio_id, mensaje_id, proveedor, modelo, tokens_entrada, tokens_salida, tokens_cache, costo_microusd, latencia_ms, ok, error)
       VALUES (app_condominio(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [meta.mensajeId || null, prov.nombre, modelo, uso.entrada + uso.escritura, uso.salida, uso.cache, costoMicroUsd(modelo, uso.entrada, uso.salida, uso.cache, uso.escritura), ms, !error, error ? String(error.message).slice(0, 300) : null]));
  } catch (e: any) {
    console.error('[llm] no pude registrar el uso:', e.message);   // medir nunca debe tumbar la respuesta
  }
}

export async function generar({ system, mensajes, herramientas = [] }: { system: string; mensajes: any[]; herramientas?: any[] }, meta: any = {}) {
  const todos = fijos || (await Promise.all(nombresProveedores().map((n) => cargar(n).catch((e) => e))));
  const activos = todos.filter((p) => p instanceof Error || !((pausados.get(p.nombre) || 0) > Date.now()));
  const provs = activos.some((p) => !(p instanceof Error)) ? activos : todos;
  let primero: any = null;
  let intentadas = 0;
  for (const prov of provs) {
    if (prov instanceof Error) { primero ||= prov; continue; }
    for (let intento = 0; ; intento++) {
      const t0 = Date.now();
      try {
        intentadas++;
        const r: any = await conTope(() => prov.generar({ system, mensajes, herramientas }));
        await registrarUso(meta, prov, r, Date.now() - t0);
        pausados.delete(prov.nombre);
        return {
          texto: (r && r.texto) || '',
          llamadas: (r && Array.isArray(r.llamadas) ? r.llamadas : []).map((l: any, i: number) => ({ id: l.id || `llamada-${i}`, nombre: l.nombre, args: l.args || {} })),
          crudo: r ? r.crudo : undefined,
        };
      } catch (e: any) {
        const codigo = e.codigo || 'OTRO';
        if (codigo !== 'SIN_CLAVE') await registrarUso(meta, prov, null, Date.now() - t0, e);
        if (codigo === 'SIN_SALDO' || codigo === 'CLAVE_INVALIDA') {
          pausados.set(prov.nombre, Date.now() + PAUSA_MS());
          console.error(`[llm] ${prov.nombre}: ${codigo} (${e.message}). Se salta ${PAUSA_MS() / 1000} s.`);
        }
        // Errores que no son del proveedor pero sí de este pedido: no tiene sentido probar con otro igual
        if (!primero || (primero.codigo === 'SIN_CLAVE' && codigo !== 'SIN_CLAVE')) primero = e;
        if ((codigo === 'CUOTA' || codigo === 'SATURADO') && intento < reintentos()) { await espera(backoff(intento)); continue; }
        break;   // al siguiente proveedor
      }
    }
  }
  throw primero || errorLLM('OTRO', 'No hay proveedor de IA configurado.');
}

// Solo para pruebas: fija los proveedores. null vuelve a LLM_PROVIDERS.
export function _usarProveedores(p: ProveedorLLM[] | null) {
  fijos = p;
}
