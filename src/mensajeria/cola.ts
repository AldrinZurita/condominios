// Piezas comunes de las dos colas (entrada y salida), ambas hechas con tablas de PostgreSQL.
// Por qué sin Redis: la cola vive en la misma base que los datos, así que "guardar el cambio" y "dejar el aviso
// en cola" ocurren en UNA transacción (nunca se pierde ni se duplica un aviso), y hay una sola cosa que operar.
import type { Pool, PoolClient } from 'pg';

// Transacción como rol condo_worker: ve y toma trabajo de todos los condominios, pero solo de las dos tablas de colas.
export async function comoWorker<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL ROLE condo_worker');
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

// Despierta a los workers ociosos apenas llega trabajo (sin esperar a su siguiente ronda de consulta).
export function crearDespertador() {
  const esperando = new Set<() => void>();
  return {
    despertar() {
      const lista = [...esperando];
      esperando.clear();
      for (const f of lista) f();
    },
    esperar(ms: number) {
      return new Promise<void>((resolver) => {
        const fin = () => { clearTimeout(t); esperando.delete(fin); resolver(); };
        const t = setTimeout(fin, ms);
        esperando.add(fin);
      });
    },
  };
}
export type Despertador = ReturnType<typeof crearDespertador>;

export interface HandleWorker {
  detener(): Promise<void>;
}
