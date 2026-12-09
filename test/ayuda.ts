// Ayudas de las pruebas: un condominio de demo limpio, el dominio atado a él y una forma de leer los avisos enviados.
import type { Pool } from 'pg';
import { crearPool } from '../db/conexion.ts';
import { importarDemo } from '../db/importar-demo.ts';
import { usarPool } from '../src/bd.ts';
import { invalidarConfig } from '../src/contexto.ts';
import { crearDominio } from '../src/dominio/index.ts';
import { normalizarTelefono } from '../src/util.ts';

export const TEL = {
  CARLA: '+59170000001', JORGE: '+59170000002', LUCIA: '+59170000003',
  CASETA: '+59170000100', ADMIN: '+59170000200', DIRECTIVA: '+59170000300',
  ELFEC: '+59170000900', PEDIDOSYA: '+59170000901', DESCONOCIDO: '+59171234567',
};

export async function prepararDemo(maxPool = 30) {
  const pool: Pool = crearPool(undefined, maxPool);
  usarPool(pool);
  const cond = await importarDemo(pool, {});   // solo configuración y residentes; sin registros operativos
  invalidarConfig();
  const d = crearDominio(cond);

  // Deja el condominio sin registros operativos (como una base vacía del MVP)
  const reiniciar = async () => {
    await pool.query(
      `TRUNCATE reservas, visitas, paquetes, tecnicos, tickets, pedidos, derivaciones, comunicados, mensajes, notificaciones, contadores, estado_conversacion, uso_ia CASCADE`);
    invalidarConfig();
  };

  // Textos enviados a un teléfono (bandeja de salida), del más antiguo al más nuevo
  const salidas = async (tel: string) =>
    (await pool.query('SELECT texto FROM notificaciones WHERE telefono = $1 ORDER BY id', [normalizarTelefono(tel)])).rows as { texto: string }[];

  const cerrar = async () => { usarPool(null); await pool.end(); };
  return { pool, cond, d, reiniciar, salidas, cerrar };
}
