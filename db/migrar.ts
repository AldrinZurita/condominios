// Aplica en orden las migraciones de db/migraciones/*.sql que aún no se aplicaron.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crearPool } from './conexion.ts';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migraciones');
const pool = crearPool(undefined, 1);
await pool.query('CREATE TABLE IF NOT EXISTS migraciones (nombre text PRIMARY KEY, aplicada_en timestamptz NOT NULL DEFAULT now())');
const hechas = new Set((await pool.query('SELECT nombre FROM migraciones')).rows.map((r) => r.nombre));
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
  if (hechas.has(f)) continue;
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(fs.readFileSync(path.join(dir, f), 'utf8'));
    await c.query('INSERT INTO migraciones (nombre) VALUES ($1)', [f]);
    await c.query('COMMIT');
    console.log('aplicada', f);
  } catch (e) {
    await c.query('ROLLBACK');
    console.error('falló', f, (e as Error).message);
    process.exitCode = 1;
    break;
  } finally {
    c.release();
  }
}
await pool.end();
