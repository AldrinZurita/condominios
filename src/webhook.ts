// Webhook de la WhatsApp Cloud API (Meta). Dos rutas en /webhook:
//  · GET  → verificación inicial del enlace (Meta manda hub.verify_token y espera el hub.challenge de vuelta).
//  · POST → mensajes entrantes. Se valida la firma X-Hub-Signature-256 (HMAC-SHA256 del cuerpo con el secreto de la app),
//           se identifica el condominio por el phone_number_id y el mensaje entra a la cola de entrada.
// Variables: WHATSAPP_VERIFY_TOKEN (texto que tú eliges y pones también en Meta) y WHATSAPP_APP_SECRET (Configuración básica de la app).
// Sin WHATSAPP_APP_SECRET el POST se rechaza: nunca se aceptan mensajes sin firma.
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { obtenerPool } from './bd.ts';
import { conDominio } from './contexto.ts';
import { encolarMensaje } from './mensajeria/entrada.ts';

const AVISO_NO_TEXTO = 'Por ahora solo puedo leer mensajes de texto. ¿Puedes escribirme tu consulta?';

const igual = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export function firmaValida(cuerpo: Buffer, cabecera: string | undefined, secreto: string): boolean {
  if (!cabecera || !cabecera.startsWith('sha256=')) return false;
  const esperada = crypto.createHmac('sha256', secreto).update(cuerpo).digest('hex');
  return igual(cabecera.slice(7), esperada);
}

// Procesa el JSON de Meta. Devuelve cuántos mensajes encoló (lo usan también las pruebas).
export async function procesarEntrega(body: any, pool: Pool = obtenerPool()): Promise<number> {
  let encolados = 0;
  for (const entrada of body?.entry || []) {
    for (const cambio of entrada?.changes || []) {
      const v = cambio?.value;
      const pid = v?.metadata?.phone_number_id;
      if (!pid || !Array.isArray(v?.messages)) continue;           // 'statuses' (entregado, leído…) no se procesan
      const { rows } = await pool.query(`SELECT condominio_id FROM whatsapp_numeros WHERE phone_number_id = $1 AND estado = 'activo'`, [pid]);
      if (!rows[0]) { console.warn(`[webhook] phone_number_id sin condominio activo: ${pid}`); continue; }
      const cond: string = rows[0].condominio_id;
      for (const m of v.messages) {
        if (!m?.from || !m?.id) continue;
        if (m.type === 'text' && m.text?.body) {
          const r = await encolarMensaje(cond, { telefono: m.from, texto: m.text.body, waMessageId: m.id }, pool);
          if (!r.duplicado) encolados++;
        } else {
          // audio, imagen, ubicación… aún no se procesan: se avisa una vez (el duplicado de Meta se descarta por su id)
          const r = await encolarMensaje(cond, { telefono: m.from, texto: `[${m.type || 'mensaje'} no soportado]`, waMessageId: m.id, tipo: String(m.type || 'otro'), estado: 'hecho' }, pool);
          if (!r.duplicado) {
            await conDominio(cond, (ctx) => ctx.enviar(m.from.startsWith('+') ? m.from : '+' + m.from, AVISO_NO_TEXTO), pool);
          }
        }
      }
    }
  }
  return encolados;
}

export async function rutasWebhook(app: FastifyInstance, pool: Pool = obtenerPool()) {
  // plugin encapsulado: solo aquí se conserva el cuerpo crudo (la firma se calcula sobre los bytes exactos)
  await app.register(async (s) => {
    s.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req: any, body: Buffer, done) => {
      req.cuerpoCrudo = body;
      try { done(null, body.length ? JSON.parse(body.toString('utf8')) : {}); } catch (e: any) { e.statusCode = 400; done(e); }
    });

    s.get('/webhook', async (req, reply) => {
      const q = req.query as any;
      const esperado = process.env.WHATSAPP_VERIFY_TOKEN;
      if (esperado && q['hub.mode'] === 'subscribe' && igual(String(q['hub.verify_token'] ?? ''), esperado)) {
        return reply.type('text/plain').send(String(q['hub.challenge'] ?? ''));
      }
      return reply.code(403).send('prohibido');
    });

    s.post('/webhook', async (req: any, reply) => {
      const secreto = process.env.WHATSAPP_APP_SECRET;
      if (!secreto) return reply.code(503).send({ ok: false, error: 'Falta WHATSAPP_APP_SECRET.' });
      if (!firmaValida(req.cuerpoCrudo || Buffer.alloc(0), req.headers['x-hub-signature-256'] as string, secreto)) {
        return reply.code(401).send({ ok: false, error: 'Firma inválida.' });
      }
      try {
        await procesarEntrega(req.body, pool);
      } catch (e: any) {
        console.error('[webhook] no pude encolar:', e.message || e.code || e);
        return reply.code(500).send({ ok: false });   // Meta reintenta; los duplicados se descartan por wa_message_id
      }
      return { ok: true };
    });
  });
}
