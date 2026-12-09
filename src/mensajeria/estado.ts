// Estado corto de una conversación (p. ej. el comunicado que espera el "sí" del admin), guardado en la base:
// así cualquier instancia del servidor puede continuar la conversación y no se pierde si se reinicia.
import { conDominio } from '../contexto.ts';
import type { EstadoConv } from '../ia/comandos.ts';
import { normalizarTelefono } from '../util.ts';

export function estadoDe(cond: string, telefono: string, pool?: any): EstadoConv {
  const tel = normalizarTelefono(telefono);
  return {
    async obtener(clave) {
      return conDominio(cond, async (ctx) => {
        const { rows } = await ctx.c.query(
          'SELECT valor FROM estado_conversacion WHERE telefono = $1 AND clave = $2 AND expira_en > now()', [tel, clave]);
        return rows[0] ? rows[0].valor : undefined;
      }, pool);
    },
    async guardar(clave, valor) {
      await conDominio(cond, (ctx) => ctx.c.query(
        `INSERT INTO estado_conversacion (condominio_id, telefono, clave, valor) VALUES (app_condominio(), $1, $2, $3)
         ON CONFLICT (condominio_id, telefono, clave) DO UPDATE SET valor = EXCLUDED.valor, expira_en = now() + interval '1 hour'`,
        [tel, clave, JSON.stringify(valor)]), pool);
    },
    async borrar(clave) {
      await conDominio(cond, (ctx) => ctx.c.query('DELETE FROM estado_conversacion WHERE telefono = $1 AND clave = $2', [tel, clave]), pool);
    },
  };
}
