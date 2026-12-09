// Conexión a PostgreSQL y helper para trabajar "dentro" de un condominio (RLS).
import pg from 'pg';

// DATABASE_URL: dueño de las tablas (migraciones, altas de condominios, importaciones).
// APP_DATABASE_URL: rol de la app (sujeto a RLS). Si falta, se usa DATABASE_URL + SET ROLE condo_app.
export const URL_ADMIN = process.env.DATABASE_URL || 'postgres://postgres@localhost:5433/condo';

export function crearPool(url = URL_ADMIN, max = 20) {
  return new pg.Pool({ connectionString: url, max });
}

// Ejecuta fn(cliente) en una transacción como rol condo_app con el condominio fijado.
// set_config(..., true) vale solo para esta transacción: no se filtra a otras conexiones del pool.
export async function enCondominio(pool, condominioId, fn) {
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
