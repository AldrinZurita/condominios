// Conexión a PostgreSQL y helper para trabajar "dentro" de un condominio (RLS).
import pg from 'pg';
import type { Pool, PoolClient } from 'pg';

// Tipos de PostgreSQL → JavaScript, una sola vez para todo el proceso:
//  date → 'YYYY-MM-DD' (sin convertir a Date, que movería el día por zona horaria)
//  time → 'HH:MM'      int8/count → number (nuestros contadores no superan 2^53)
pg.types.setTypeParser(1082, (v: string) => v);
pg.types.setTypeParser(1083, (v: string) => v.slice(0, 5));
pg.types.setTypeParser(20, (v: string) => Number(v));

// DATABASE_URL: dueño de las tablas (migraciones, altas de condominios, importaciones).
// El servidor usa el mismo usuario pero cada transacción hace SET LOCAL ROLE condo_app,
// que no puede saltarse RLS. (En producción se puede usar un login propio con ese rol.)
export const URL_ADMIN = process.env.DATABASE_URL || 'postgres://postgres@localhost:5433/condo';

export function crearPool(url: string = URL_ADMIN, max = 20): Pool {
  return new pg.Pool({ connectionString: url, max });
}

// Ejecuta fn(cliente) en una transacción como rol condo_app con el condominio fijado.
// set_config(..., true) vale solo para esta transacción: no se filtra a otras conexiones del pool
// (por eso funciona también detrás de PgBouncer en modo transacción).
export async function enCondominio<T>(pool: Pool, condominioId: string, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL ROLE condo_app');
    await c.query("SELECT set_config('app.condominio_id', $1, true)", [condominioId]);
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
