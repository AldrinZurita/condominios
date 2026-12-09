// Carga el condominio de demo (demo-mvp/data/condominio.demo.json) y, si existe, los
// registros del MVP (demo-mvp/data/db.json: reservas, visitas...) en PostgreSQL.
// Uso: node db/importar-demo.mjs [ruta/db.json]     (repetirlo reemplaza el condominio de demo)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import os from 'node:os';
import { crearPool } from './conexion.ts';
import type { Pool } from 'pg';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const appData = path.join(aqui, '..', 'demo-mvp', 'data');
const cfg = JSON.parse(fs.readFileSync(path.join(appData, 'condominio.demo.json'), 'utf8'));
const rutaDb = process.argv[2] || path.join(appData, 'db.json');
const regArchivo = () => (fs.existsSync(rutaDb) ? JSON.parse(fs.readFileSync(rutaDb, 'utf8')) : {});

const centavos = (bs) => Math.round(Number(bs || 0) * 100);
const sinTilde = (e) => String(e).normalize('NFD').replace(/[̀-ͯ]/g, '');
// El MVP normaliza categorías desconocidas a 'otro' (el seed de demo usa 'limpieza').
const CATEGORIAS = ['reclamo', 'mantenimiento', 'ruido', 'seguridad', 'otro'];
const estado = (e) => sinTilde(e);   // 'ingresó' → 'ingreso', 'no_llegó' → 'no_llego'

// Genera registros de demo "vivos" (reservas de la semana, visitas, paquetes...) con el seed del MVP,
// calculados desde la fecha actual. El seed escribe en un archivo temporal que se descarta.
export function generarRegistrosDemo(): any {
  const tmp = path.join(os.tmpdir(), `condominios-seed-${process.pid}.json`);
  process.env.DB_PATH = tmp;
  const requerir = createRequire(import.meta.url);
  const db = requerir(path.join(appData, 'seed.js')).sembrar();
  fs.rmSync(tmp, { force: true });
  return db;
}

// registros: objeto con reservas, visitas... (forma del db.json del MVP). Sin él, solo la configuración.
export async function importarDemo(pool: Pool, registros: any = regArchivo()) {
  const reg: any = registros || {};
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("DELETE FROM condominios WHERE slug = 'condominio-demo'");
    const k = cfg.condominio;
    const { rows: [{ id: cond }] } = await c.query(
      `INSERT INTO condominios (slug, nombre, ciudad, tipo, zona_horaria, horario_admin, politicas, expensas_config, emergencias, servicios_externos, reglamento_texto, demo)
       VALUES ('condominio-demo', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [k.nombre, k.ciudad, k.tipo, k.zona_horaria, k.horario_admin, cfg.politicas, cfg.expensas, cfg.emergencias, cfg.servicios_externos, cfg.reglamento_texto, cfg.demo || null]);
    await c.query("INSERT INTO whatsapp_numeros (condominio_id, phone_number_id, numero) VALUES ($1, 'demo-phone-number-id', '+59170000100')", [cond]);
    for (const [tema, rol] of Object.entries(cfg.ruteo)) await c.query('INSERT INTO ruteo VALUES ($1,$2,$3)', [cond, tema, rol]);
    for (const [i, f] of cfg.faq.entries()) await c.query('INSERT INTO faq (condominio_id, pregunta, respuesta, orden) VALUES ($1,$2,$3,$4)', [cond, f.p, f.r, i]);

    // Personas por teléfono (una persona puede vivir en varias unidades)
    const persona = new Map();   // telefono → uuid
    const nuevaPersona = async (nombre, telefono) => {
      if (persona.has(telefono)) return persona.get(telefono);
      const { rows: [{ id }] } = await c.query('INSERT INTO personas (condominio_id, nombre, telefono) VALUES ($1,$2,$3) RETURNING id', [cond, nombre, telefono]);
      persona.set(telefono, id);
      return id;
    };
    for (const [rol, p] of Object.entries(cfg.contactos) as [string, any][]) {
      if (!p) continue;
      const pid = await nuevaPersona(p.nombre, p.telefono);
      await c.query('INSERT INTO personal VALUES ($1,$2,$3,$4,$5)', [cond, pid, rol, p.cargo || null, p.horario || null]);
    }
    const unidad = new Map();    // codigo → uuid
    const periodoActual = new Date().toISOString().slice(0, 7) + '-01';
    const mesesAtras = (n) => { const d = new Date(periodoActual + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() - n); return d.toISOString().slice(0, 10); };
    const mensual = centavos(cfg.expensas.monto_mensual);
    for (const un of cfg.unidades) {
      const { rows: [{ id }] } = await c.query('INSERT INTO unidades (condominio_id, codigo, demo_chat) VALUES ($1,$2,$3) RETURNING id', [cond, un.id, !!un.demo_chat]);
      unidad.set(un.id, id);
      for (const r of un.residentes) {
        const pid = await nuevaPersona(r.nombre, r.telefono);
        await c.query('INSERT INTO residencias VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [cond, pid, id, r.rol || 'propietario']);
      }
      // Mora del MVP (meses adeudados) → cargos impagos de los últimos N meses; el resto, 3 meses pagados.
      const mora = un.expensas.estado === 'en_mora' ? un.expensas.meses : 0;
      for (let m = 0; m < 3 + mora; m++) {
        await c.query('INSERT INTO expensas_cargos (condominio_id, unidad_id, periodo, monto_centavos, pagado_en) VALUES ($1,$2,$3,$4,$5)',
          [cond, id, mesesAtras(m), mensual, m < mora ? null : new Date(mesesAtras(m) + 'T15:00:00Z')]);
      }
    }
    const area = new Map();
    for (const a of cfg.areas) {
      const { rows: [{ id }] } = await c.query(
        `INSERT INTO areas (condominio_id, nombre, reservable, modo, horario, duracion_turno_min, max_invitados, costo_centavos, garantia_centavos, aprobacion, anticipacion_min_horas, max_reservas_unidad_mes, reglas)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [cond, a.nombre, a.reservable, a.modo || null, a.horario || null, a.duracion_turno || null, a.max_invitados ?? null, centavos(a.costo), centavos(a.garantia),
          a.aprobacion || 'automatica', a.anticipacion_min_horas || 0, a.max_reservas_por_unidad_mes ?? null, a.reglas || null]);
      area.set(a.nombre, id);
      for (const b of a.bloques || []) { const [i, f] = b.split('-'); await c.query('INSERT INTO area_bloques VALUES ($1,$2,$3,$4)', [cond, id, i.trim(), f.trim()]); }
    }

    // ---- Registros del MVP (si hay) ----
    const pid = (t) => (t ? persona.get(t) || null : null);
    const ins = async (tabla, cols, vals) => c.query(
      `INSERT INTO ${tabla} (condominio_id, ${cols.join(',')}) VALUES ($1,${cols.map((_, i) => '$' + (i + 2)).join(',')})`, [cond, ...vals]);
    for (const r of reg.reservas || []) await ins('reservas', ['codigo', 'unidad_id', 'persona_id', 'area_id', 'fecha', 'inicio', 'fin', 'invitados', 'estado', 'costo_centavos', 'garantia_centavos', 'creado_en'],
      [r.id, unidad.get(r.unidad), pid(r.telefono), area.get(r.area), r.fecha, r.inicio, r.fin, r.invitados, r.estado, centavos(r.costo), centavos(r.garantia), r.creado_en]);
    for (const v of reg.visitas || []) await ins('visitas', ['codigo', 'unidad_id', 'persona_id', 'nombre_visita', 'ci', 'placa', 'fecha', 'hora_aprox', 'tipo', 'recurrente', 'motivo', 'estado', 'creado_en'],
      [v.id, unidad.get(v.unidad), pid(v.telefono), v.nombre_visita, v.ci, v.placa, v.fecha, v.hora_aprox || null, v.tipo, v.recurrente, v.motivo || null, estado(v.estado), v.creado_en]);
    for (const p of reg.paquetes || []) await ins('paquetes', ['codigo', 'unidad_id', 'persona_id', 'tipo', 'descripcion', 'estado', 'quien_recibe', 'llegada_en', 'creado_en'],
      [p.id, unidad.get(p.unidad), pid(p.telefono), p.tipo, p.descripcion, p.estado, p.quien_recibe, p.llegada_en || null, p.creado_en]);
    for (const t of reg.tecnicos || []) await ins('tecnicos', ['codigo', 'unidad_id', 'persona_id', 'servicio', 'motivo', 'fecha', 'desde', 'hasta', 'origen', 'estado', 'creado_en'],
      [t.id, unidad.get(t.unidad) || null, pid(t.telefono), t.servicio, t.motivo, t.fecha, t.desde || null, t.hasta || null, t.origen === 'externo' ? 'externo' : 'residente', estado(t.estado), t.creado_en]);
    for (const t of reg.tickets || []) await ins('tickets', ['codigo', 'unidad_id', 'persona_id', 'categoria', 'descripcion', 'estado', 'asignado_a', 'creado_en'],
      [t.id, unidad.get(t.unidad), pid(t.telefono), CATEGORIAS.includes(t.categoria) ? t.categoria : 'otro', t.descripcion, t.estado, t.asignado_a, t.creado_en]);
    for (const p of reg.pedidos || []) await ins('pedidos', ['codigo', 'unidad_id', 'persona_id', 'texto', 'estado', 'creado_en'],
      [p.id, unidad.get(p.unidad), pid(p.telefono), p.texto, p.estado, p.creado_en]);
    for (const d of reg.derivaciones || []) await ins('derivaciones', ['codigo', 'unidad_id', 'persona_id', 'rol_origen', 'tema', 'rol_destino', 'motivo', 'resumen_conversacion', 'urgente', 'fuera_de_horario', 'estado', 'respuesta', 'respondida_en', 'creado_en'],
      [d.id, unidad.get(d.unidad) || null, pid(d.telefono), d.rol_origen, d.tema, d.rol_destino, d.motivo, d.resumen_conversacion, !!d.urgente, !!d.fuera_de_horario, d.estado, d.respuesta || null, d.respondida_en || null, d.creado_en]);
    for (const m of reg.comunicados || []) await ins('comunicados', ['codigo', 'texto', 'filtro', 'destinatarios', 'creado_en'], [m.id, m.texto, m.filtro, m.destinatarios, m.creado_en]);
    // Contadores: que el próximo código siga después del último importado.
    for (const [prefijo, valor] of Object.entries(reg.seq || {}) as [string, number][]) {
      if (valor > 0) await c.query('INSERT INTO contadores VALUES ($1,$2,$3)', [cond, prefijo, valor]);
    }
    await c.query('COMMIT');
    return cond;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pool = crearPool(undefined, 2);
  // Con una ruta a un db.json usa esos registros; sin ruta, genera los de demo con el seed del MVP.
  const cond = await importarDemo(pool, process.argv[2] ? regArchivo() : generarRegistrosDemo());
  const { rows } = await pool.query(
    `SELECT (SELECT count(*) FROM unidades) unidades, (SELECT count(*) FROM personas) personas, (SELECT count(*) FROM reservas) reservas,
            (SELECT count(*) FROM visitas) visitas, (SELECT count(*) FROM paquetes) paquetes, (SELECT count(*) FROM tickets) tickets`);
  console.log('Condominio de demo cargado:', cond, rows[0]);
  await pool.end();
}
