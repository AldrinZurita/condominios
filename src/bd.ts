// Pool de conexiones único del proceso. Los tests pueden reemplazarlo con usarPool().
import type { Pool } from 'pg';
import { crearPool } from '../db/conexion.ts';

let pool: Pool | null = null;

export function obtenerPool(): Pool {
  if (!pool) pool = crearPool(undefined, Number(process.env.PG_POOL_MAX) || 30);
  return pool;
}

export function usarPool(p: Pool | null) {
  pool = p;
}
