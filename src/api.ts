// API HTTP (misma forma que la del MVP, para que el simulador y el panel funcionen sin cambios).
// Sirve a UN condominio (el de la demo, por su slug). Con WhatsApp real, el condominio sale del
// phone_number_id del webhook (fase 2); el panel multi-condominio llega en la fase 3.
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { obtenerPool } from './bd.ts';
import { conDominio, invalidarConfig } from './contexto.ts';
import { crearDominio } from './dominio/index.ts';
import { encolarMensaje } from './mensajeria/entrada.ts';
import { comoWorker } from './mensajeria/cola.ts';
import { estadoCola } from './ia/llm.ts';
import { ahoraIso, normalizarTelefono } from './util.ts';
import { importarDemo, generarRegistrosDemo } from '../db/importar-demo.ts';

export interface OpcionesApi { slug?: string; pool?: Pool; permitirReset?: boolean }

// Los timestamptz salen con la hora local de La Paz, como en el MVP.
const aLocal = (fila: any) => {
  const o: any = {};
  for (const [k, v] of Object.entries(fila)) if (k !== 'condominio_id') o[k] = v instanceof Date ? ahoraIso(v) : v;
  return o;
};

const LISTAS: Record<string, string> = {
  visitas: 'v_visitas', paquetes: 'v_paquetes', tecnicos: 'v_tecnicos', tickets: 'v_tickets',
  derivaciones: 'v_derivaciones', pedidos: 'v_pedidos', comunicados: 'v_comunicados',
};

export async function rutasApi(app: FastifyInstance, { slug = process.env.CONDOMINIO_SLUG || 'condominio-demo', pool = obtenerPool(), permitirReset = process.env.DEMO_RESET !== '0' }: OpcionesApi = {}) {
  let condId: string | null = null;
  const cond = async () => {
    if (!condId) {
      const { rows } = await pool.query("SELECT id FROM condominios WHERE slug = $1 AND estado = 'activo'", [slug]);
      if (!rows[0]) throw Object.assign(new Error(`No existe el condominio "${slug}". Corre: npm run db:importar-demo`), { statusCode: 503 });
      condId = rows[0].id;
    }
    return condId!;
  };
  const dominio = async () => crearDominio(await cond(), pool);
  const responder = (reply: any, r: any) => reply.code(r && r.ok ? 200 : 400).send(r);

  // ---------- mensajes ----------
  app.post('/api/mensajes', async (req, reply) => {
    const { telefono, texto } = (req.body as any) || {};
    if (!telefono || typeof texto !== 'string' || !texto.trim()) return reply.code(400).send({ ok: false, error: 'Faltan "telefono" y/o "texto".' });
    await encolarMensaje(await cond(), { telefono, texto }, pool);
    return reply.code(202).send({ ok: true });
  });

  // mensajes con id > desde; con telefono, solo los de ese chat. Misma forma que el MVP (direccion entrada/salida).
  app.get('/api/mensajes', async (req) => {
    const q = req.query as any;
    const desde = Number(q.desde) || 0;
    const tel = q.telefono ? normalizarTelefono(q.telefono) : null;
    return conDominio(await cond(), async (ctx) => {
      const { rows } = await ctx.c.query(
        `SELECT id, telefono, direccion, texto, creado_en FROM mensajes WHERE id > $1 AND ($2::text IS NULL OR telefono = $2) ORDER BY id LIMIT 1000`, [desde, tel]);
      return rows.map((m) => ({ id: m.id, telefono: m.telefono, direccion: m.direccion === 'entrante' ? 'entrada' : 'salida', texto: m.texto, ts: ahoraIso(m.creado_en) }));
    }, pool);
  });

  // ---------- configuración ----------
  app.get('/api/config', async () => {
    const { condominio, contactos, areas, unidades, servicios_externos, demo } = await (await dominio()).getConfig();
    return { condominio, contactos, areas, unidades, servicios_externos: servicios_externos || null, externos: (demo && demo.externos) || [] };
  });

  // ---------- listas (más nuevas primero) ----------
  app.get('/api/reservas', async (req) => {
    const { desde, hasta } = req.query as any;
    return conDominio(await cond(), async (ctx) => (await ctx.c.query(
      `SELECT * FROM v_reservas WHERE ($1::date IS NULL OR fecha >= $1) AND ($2::date IS NULL OR fecha <= $2) ORDER BY creado_en DESC LIMIT 1000`,
      [desde || null, hasta || null])).rows.map(aLocal), pool);
  });
  for (const [ruta, vista] of Object.entries(LISTAS)) {
    app.get(`/api/${ruta}`, async () => conDominio(await cond(), async (ctx) =>
      (await ctx.c.query(`SELECT * FROM ${vista} ORDER BY creado_en DESC LIMIT 1000`)).rows.map(aLocal), pool));
  }

  // ---------- acciones del panel ----------
  app.post('/api/reservas/:id/aprobar', async (req, reply) => responder(reply, await (await dominio()).aprobarReserva((req.params as any).id)));
  app.post('/api/reservas/:id/rechazar', async (req, reply) => responder(reply, await (await dominio()).rechazarReserva((req.params as any).id, (req.body as any)?.motivo)));
  app.post('/api/tickets/:id/estado', async (req, reply) => responder(reply, await (await dominio()).actualizarTicket((req.params as any).id, (req.body as any)?.estado)));
  app.post('/api/comunicados', async (req, reply) => {
    const { texto, filtro } = (req.body as any) || {};
    return responder(reply, await (await dominio()).enviarComunicado({ texto, filtro }));
  });
  app.get('/api/estado-cuentas', async (req, reply) => responder(reply, await (await dominio()).estadoCuentas()));
  app.get('/api/resumen', async (req, reply) => responder(reply, await (await dominio()).resumenDia((req.query as any).fecha)));
  app.post('/api/derivaciones/:id/responder', async (req, reply) => responder(reply, await (await dominio()).responderDerivacion((req.params as any).id, (req.body as any)?.texto)));

  // ---------- demo ----------
  app.post('/api/reset', async (req, reply) => {
    if (!permitirReset) return reply.code(403).send({ ok: false, error: 'El reinicio de la demo está desactivado.' });
    condId = await importarDemo(pool, generarRegistrosDemo());
    invalidarConfig();
    return { ok: true };
  });

  // ---------- salud y métricas ----------
  app.get('/api/health', async (req, reply) => {
    try {
      await pool.query('SELECT 1');
      return { ok: true };
    } catch (e: any) {
      return reply.code(503).send({ ok: false, error: e.message });
    }
  });

  // Fondo de las colas, errores y gasto de IA. Para vigilar desde un monitor externo (UptimeRobot, Grafana…).
  app.get('/api/metricas', async () => {
    const colas = await comoWorker(pool, async (c) => {
      const m = (await c.query(
        `SELECT count(*) FILTER (WHERE estado_proceso = 'pendiente')::int AS pendientes,
                count(*) FILTER (WHERE estado_proceso = 'procesando')::int AS procesando,
                count(*) FILTER (WHERE estado_proceso = 'fallido')::int AS fallidos,
                coalesce(extract(epoch FROM now() - min(creado_en) FILTER (WHERE estado_proceso = 'pendiente')), 0)::int AS espera_max_s
         FROM mensajes WHERE direccion = 'entrante' AND creado_en > now() - interval '1 day'`)).rows[0];
      const n = (await c.query(
        `SELECT count(*) FILTER (WHERE estado IN ('pendiente', 'enviando'))::int AS pendientes, count(*) FILTER (WHERE estado = 'fallida')::int AS fallidas
         FROM notificaciones WHERE creado_en > now() - interval '1 day'`)).rows[0];
      return { entrada: m, salida: n };
    });
    const ia = await conDominio(await cond(), async (ctx) => (await ctx.c.query(
      `SELECT count(*)::int AS llamadas, count(*) FILTER (WHERE NOT ok)::int AS errores, coalesce(sum(costo_microusd), 0)::float8 / 1e6 AS costo_usd,
              coalesce(round(avg(latencia_ms)), 0)::int AS latencia_ms
       FROM uso_ia WHERE creado_en > now() - interval '1 hour'`)).rows[0], pool);
    return { colas, ia_ultima_hora: ia, ia_en_vuelo: estadoCola() };
  });

  // JSON inválido u otros errores → {ok:false, error}
  app.setErrorHandler((err: any, req, reply) => {
    const status = err.statusCode || 500;
    if (status >= 500) console.error('[api]', err);
    reply.code(status).send({ ok: false, error: status === 400 ? 'JSON inválido.' : status >= 500 && status !== 503 ? 'Error interno del servidor.' : err.message });
  });
}
