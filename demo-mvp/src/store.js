// Persistencia mínima: un único archivo JSON en disco, lectura/escritura síncrona.
// Se mantiene una copia en memoria para que todos los módulos trabajen sobre el mismo objeto.
const fs = require('node:fs');
const path = require('node:path');

// DB_PATH permite a los tests usar un archivo temporal.
const RUTA_DB = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'db.json');

const COLECCIONES = [
  'mensajes', 'reservas', 'visitas', 'paquetes', 'tecnicos', 'tickets',
  'pedidos', 'derivaciones', 'comunicados', 'autorizaciones_pendientes',
];
const PREFIJOS = ['R', 'V', 'P', 'T', 'TK', 'PG', 'D', 'C', 'M'];

let cache = null;

// Estructura vacía según el modelo de datos de docs/arquitectura.md
function dbVacia() {
  const db = { seq: {} };
  for (const p of PREFIJOS) db.seq[p] = 0;
  for (const c of COLECCIONES) db[c] = [];
  return db;
}

// Completa colecciones/contadores que falten (por si el archivo es de una versión anterior)
function normalizar(db) {
  const base = dbVacia();
  db.seq = { ...base.seq, ...(db.seq || {}) };
  for (const c of COLECCIONES) if (!Array.isArray(db[c])) db[c] = [];
  return db;
}

function existe() {
  return fs.existsSync(RUTA_DB);
}

function leer() {
  if (cache) return cache;
  if (existe()) {
    try {
      cache = normalizar(JSON.parse(fs.readFileSync(RUTA_DB, 'utf8')));
    } catch (e) {
      console.error('[store] db.json ilegible, se usa una base vacía:', e.message);
      cache = dbVacia();
    }
  } else {
    cache = dbVacia();
  }
  return cache;
}

function guardar(db) {
  cache = normalizar(db);
  fs.mkdirSync(path.dirname(RUTA_DB), { recursive: true });
  const tmp = RUTA_DB + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2));
  fs.renameSync(tmp, RUTA_DB);
  return cache;
}

// Devuelve el siguiente id legible: 'R-1', 'V-2', 'TK-3'... y persiste el contador.
function siguienteId(prefijo) {
  const db = leer();
  db.seq[prefijo] = (db.seq[prefijo] || 0) + 1;
  guardar(db);
  return `${prefijo}-${db.seq[prefijo]}`;
}

module.exports = { leer, guardar, siguienteId, dbVacia, existe, RUTA_DB };
