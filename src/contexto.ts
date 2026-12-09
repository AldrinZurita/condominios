// Contexto de una operación: una transacción abierta como rol condo_app para UN condominio,
// con su configuración cargada. Toda función del dominio recibe este contexto.
import type { Pool, PoolClient } from 'pg';
import { enCondominio } from '../db/conexion.ts';
import { obtenerPool } from './bd.ts';

export interface Config {
  condominio: { nombre: string; ciudad: string; tipo: string; zona_horaria: string; horario_admin: string | null };
  contactos: Record<string, { nombre: string; telefono: string; horario?: string | null; cargo?: string | null } | null>;
  ruteo: Record<string, string>;
  politicas: Record<string, any>;
  expensas: Record<string, any>;
  emergencias: Record<string, any>;
  servicios_externos: Record<string, any>;
  areas: any[];
  unidades: { id: string; residentes: { nombre: string; telefono: string; rol: string }[]; demo_chat?: boolean }[];
  faq: { p: string; r: string }[];
  reglamento_texto: string | null;
  demo: any;
}

export interface Ctx {
  c: PoolClient;
  cond: string;
  cfg: Config;
  // Encola un WhatsApp para `telefono` en la bandeja de salida (misma transacción que el cambio).
  enviar(telefono: string, texto: string): Promise<void>;
  // Lo mismo para muchos destinatarios con una sola consulta (comunicados).
  enviarMuchos(telefonos: string[], texto: string): Promise<void>;
  // Funciones que se ejecutan solo si la transacción se confirma (p. ej. despertar al worker de salida).
  despues: Array<() => void>;
}

// ---------- configuración por condominio, con caché corto ----------
const TTL_MS = Number(process.env.CONFIG_TTL_MS ?? 30_000);
const cache = new Map<string, { cfg: Config; t: number }>();

export function invalidarConfig(cond?: string) {
  if (cond) cache.delete(cond);
  else cache.clear();
}

async function cargarConfig(c: PoolClient, cond: string): Promise<Config> {
  const q = async (sql: string, p: any[] = []) => (await c.query(sql, p)).rows;
  const [k] = await q('SELECT * FROM condominios WHERE id = $1', [cond]);
  if (!k) throw new Error('Condominio no encontrado o inactivo.');
  const contactos: Config['contactos'] = { caseta: null, admin: null, directiva: null, mantenimiento: null };
  for (const r of await q(
    `SELECT pe.rol, pe.cargo, pe.horario, p.nombre, p.telefono FROM personal pe JOIN personas p ON p.id = pe.persona_id ORDER BY p.creado_en, p.nombre`)) {
    if (!contactos[r.rol]) contactos[r.rol] = { nombre: r.nombre, telefono: r.telefono, horario: r.horario, cargo: r.cargo };
  }
  const ruteo: Record<string, string> = {};
  for (const r of await q('SELECT tema, rol_destino FROM ruteo')) ruteo[r.tema] = r.rol_destino;
  const bloques: Record<string, string[]> = {};
  for (const b of await q('SELECT area_id, inicio, fin FROM area_bloques ORDER BY inicio')) (bloques[b.area_id] ||= []).push(`${b.inicio}-${b.fin}`);
  const areas = (await q('SELECT * FROM areas ORDER BY nombre')).map((a) => {
    const o: any = { nombre: a.nombre, reservable: a.reservable };
    if (a.modo) o.modo = a.modo;
    if (a.modo === 'bloques') o.bloques = bloques[a.id] || [];
    if (a.horario) o.horario = a.horario;
    if (a.duracion_turno_min) o.duracion_turno = a.duracion_turno_min;
    if (a.max_invitados != null) o.max_invitados = a.max_invitados;
    if (a.reservable) {
      o.costo = a.costo_centavos / 100;
      o.garantia = a.garantia_centavos / 100;
      o.aprobacion = a.aprobacion;
      o.anticipacion_min_horas = a.anticipacion_min_horas;
      if (a.max_reservas_unidad_mes != null) o.max_reservas_por_unidad_mes = a.max_reservas_unidad_mes;
    }
    if (a.reglas) o.reglas = a.reglas;
    return o;
  });
  // Áreas en el orden del MVP (las reservables primero, como en la configuración original) no importa: se ordenan por nombre.
  const unidades: Config['unidades'] = [];
  const porId = new Map<string, any>();
  for (const u of await q('SELECT id, codigo, demo_chat FROM unidades ORDER BY length(codigo), codigo')) {
    const o: any = { id: u.codigo, residentes: [] };
    if (u.demo_chat) o.demo_chat = true;
    porId.set(u.id, o);
    unidades.push(o);
  }
  for (const r of await q(
    `SELECT re.unidad_id, re.rol, p.nombre, p.telefono FROM residencias re JOIN personas p ON p.id = re.persona_id
     ORDER BY (re.rol <> 'propietario'), p.creado_en, p.nombre`)) {
    porId.get(r.unidad_id)?.residentes.push({ nombre: r.nombre, telefono: r.telefono, rol: r.rol });
  }
  return {
    condominio: { nombre: k.nombre, ciudad: k.ciudad, tipo: k.tipo, zona_horaria: k.zona_horaria, horario_admin: k.horario_admin },
    contactos, ruteo, politicas: k.politicas, expensas: k.expensas_config, emergencias: k.emergencias,
    servicios_externos: k.servicios_externos, areas, unidades,
    faq: (await q('SELECT pregunta, respuesta FROM faq ORDER BY orden, id')).map((f) => ({ p: f.pregunta, r: f.respuesta })),
    reglamento_texto: k.reglamento_texto, demo: k.demo,
  };
}

// ---------- ejecutar dentro de un condominio ----------
export async function conDominio<T>(cond: string, fn: (ctx: Ctx) => Promise<T>, pool: Pool = obtenerPool()): Promise<T> {
  const despues: Array<() => void> = [];
  const r = await enCondominio(pool, cond, async (c) => {
    let hit = cache.get(cond);
    if (!hit || Date.now() - hit.t > TTL_MS) {
      hit = { cfg: await cargarConfig(c, cond), t: Date.now() };
      cache.set(cond, hit);
    }
    const ctx: Ctx = {
      c, cond, cfg: hit.cfg, despues,
      async enviar(telefono, texto) {
        await c.query('INSERT INTO notificaciones (condominio_id, telefono, texto) VALUES (app_condominio(), $1, $2)', [telefono, texto]);
        despues.push(avisarSalida);
      },
      async enviarMuchos(telefonos, texto) {
        if (!telefonos.length) return;
        await c.query('INSERT INTO notificaciones (condominio_id, telefono, texto) SELECT app_condominio(), t, $2 FROM unnest($1::text[]) AS t', [telefonos, texto]);
        despues.push(avisarSalida);
      },
    };
    return fn(ctx);
  });
  for (const f of despues) { try { f(); } catch { /* no debe romper la respuesta */ } }
  return r;
}

// El worker de salida se registra aquí para despertarse sin esperar su siguiente ronda.
let despertarSalida: () => void = () => {};
export const registrarDespertadorSalida = (f: () => void) => { despertarSalida = f; };
const avisarSalida = () => despertarSalida();
