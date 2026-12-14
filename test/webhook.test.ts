// Webhook de WhatsApp (firma, verificación, cola, duplicados) y canal de envío real (contra un "Meta" de mentira).
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import Fastify from 'fastify';
import { prepararDemo } from './ayuda.ts';
import { rutasWebhook } from '../src/webhook.ts';
import { comoWorker } from '../src/mensajeria/cola.ts';
import * as whatsapp from '../src/mensajeria/canales/whatsapp.ts';
import * as simulador from '../src/mensajeria/canales/simulador.ts';
import { canalPara } from '../src/mensajeria/salida.ts';

const SECRETO = 'secreto-de-prueba';
const PID = 'demo-phone-number-id';       // el que deja importarDemo en whatsapp_numeros
let t: Awaited<ReturnType<typeof prepararDemo>>;
let app: ReturnType<typeof Fastify>;

before(async () => {
  process.env.WHATSAPP_VERIFY_TOKEN = 'token-verificacion';
  process.env.WHATSAPP_APP_SECRET = SECRETO;
  t = await prepararDemo(10);
  app = Fastify();
  await rutasWebhook(app, t.pool);
  await app.ready();
});
beforeEach(() => t.reiniciar());
after(async () => { await app.close(); await t.cerrar(); });

const entrega = (mensajes: any[], pid = PID) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: 'waba', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: pid, display_phone_number: '59170000100' }, messages: mensajes } }] }],
});
const firmar = (cuerpo: string, secreto = SECRETO) => 'sha256=' + crypto.createHmac('sha256', secreto).update(cuerpo).digest('hex');
const enviar = (obj: any, firma?: string | null) => {
  const cuerpo = JSON.stringify(obj);
  return app.inject({ method: 'POST', url: '/webhook', headers: { 'content-type': 'application/json', ...(firma === null ? {} : { 'x-hub-signature-256': firma ?? firmar(cuerpo) }) }, payload: cuerpo });
};
const filas = async () => (await t.pool.query(`SELECT telefono, texto, tipo, wa_message_id, estado_proceso FROM mensajes WHERE direccion = 'entrante' ORDER BY id`)).rows;

test('GET: verificación correcta devuelve el challenge; token malo, 403', async () => {
  const ok = await app.inject({ method: 'GET', url: '/webhook?hub.mode=subscribe&hub.verify_token=token-verificacion&hub.challenge=12345' });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body, '12345');
  const mal = await app.inject({ method: 'GET', url: '/webhook?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=12345' });
  assert.equal(mal.statusCode, 403);
});

test('POST: firma inválida o ausente se rechaza y no se guarda nada', async () => {
  const msg = entrega([{ from: '59171234567', id: 'wamid.A', type: 'text', text: { body: 'hola' } }]);
  assert.equal((await enviar(msg, 'sha256=' + '0'.repeat(64))).statusCode, 401);
  assert.equal((await enviar(msg, null)).statusCode, 401);
  assert.equal((await enviar(msg, firmar(JSON.stringify(msg), 'otro-secreto'))).statusCode, 401);
  assert.equal((await filas()).length, 0);
});

test('POST: sin WHATSAPP_APP_SECRET no se aceptan mensajes (503)', async () => {
  const guardado = process.env.WHATSAPP_APP_SECRET;
  delete process.env.WHATSAPP_APP_SECRET;
  try {
    assert.equal((await enviar(entrega([{ from: '59171234567', id: 'wamid.B', type: 'text', text: { body: 'hola' } }]))).statusCode, 503);
  } finally { process.env.WHATSAPP_APP_SECRET = guardado; }
  assert.equal((await filas()).length, 0);
});

test('POST: mensaje de texto firmado entra a la cola con su teléfono normalizado; el reenvío de Meta se descarta', async () => {
  const msg = entrega([{ from: '59171234567', id: 'wamid.C', type: 'text', text: { body: 'Hola, ¿qué reservas hay?' } }]);
  assert.equal((await enviar(msg)).statusCode, 200);
  assert.equal((await enviar(msg)).statusCode, 200);          // Meta reintenta: mismo wamid
  const f = await filas();
  assert.equal(f.length, 1);
  assert.deepEqual({ ...f[0] }, { telefono: '+59171234567', texto: 'Hola, ¿qué reservas hay?', tipo: 'texto', wa_message_id: 'wamid.C', estado_proceso: 'pendiente' });
});

test('POST: número de WhatsApp desconocido y eventos de estado se ignoran con 200', async () => {
  assert.equal((await enviar(entrega([{ from: '59171234567', id: 'wamid.D', type: 'text', text: { body: 'hola' } }], 'otro-numero'))).statusCode, 200);
  const estados = { entry: [{ changes: [{ value: { metadata: { phone_number_id: PID }, statuses: [{ id: 'wamid.X', status: 'read' }] } }] }] };
  assert.equal((await enviar(estados)).statusCode, 200);
  assert.equal((await filas()).length, 0);
});

test('POST: un audio no se manda a la IA; la persona recibe un aviso', async () => {
  const msg = entrega([{ from: '59171234567', id: 'wamid.E', type: 'audio', audio: { id: 'x' } }]);
  assert.equal((await enviar(msg)).statusCode, 200);
  assert.equal((await enviar(msg)).statusCode, 200);
  const f = await filas();
  assert.equal(f.length, 1);
  assert.equal(f[0].estado_proceso, 'hecho');
  const s = await t.salidas('+59171234567');
  assert.equal(s.length, 1);
  assert.match(s[0].texto, /solo puedo leer mensajes de texto/);
});

test('canal whatsapp: llama a la API de Meta con el número del condominio y deja el mensaje en el historial', async () => {
  process.env.WHATSAPP_TOKEN = 'token-falso';
  whatsapp.olvidarNumeros();
  const original = globalThis.fetch;
  const llamadas: any[] = [];
  globalThis.fetch = (async (url: any, init: any) => {
    llamadas.push({ url: String(url), init });
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.SALIDA' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as any;
  try {
    const n: any = { id: 1, condominio_id: t.cond, telefono: '+59171234567', texto: 'Hola desde el bot', plantilla: null, parametros: null, intentos: 1 };
    const r = await comoWorker(t.pool, (c) => whatsapp.enviar(c, n));
    assert.equal(r.waMessageId, 'wamid.SALIDA');
    assert.match(llamadas[0].url, new RegExp(`/${PID}/messages$`));
    assert.equal(llamadas[0].init.headers.Authorization, 'Bearer token-falso');
    const cuerpo = JSON.parse(llamadas[0].init.body);
    assert.equal(cuerpo.to, '59171234567');
    assert.equal(cuerpo.text.body, 'Hola desde el bot');
    const { rows } = await t.pool.query(`SELECT texto, wa_message_id FROM mensajes WHERE direccion = 'saliente'`);
    assert.deepEqual({ ...rows[0] }, { texto: 'Hola desde el bot', wa_message_id: 'wamid.SALIDA' });

    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: 131047, message: 'Re-engagement message' } }), { status: 400 })) as any;
    await assert.rejects(comoWorker(t.pool, (c) => whatsapp.enviar(c, n)), /131047.*Re-engagement/);
  } finally {
    globalThis.fetch = original;
    delete process.env.WHATSAPP_TOKEN;
  }
});

test('con CANAL_SALIDA=whatsapp, los teléfonos del simulador siguen por el simulador y los que escribieron por WhatsApp, por WhatsApp', async () => {
  process.env.CANAL_SALIDA = 'whatsapp';
  try {
    const r = await enviar(entrega([{ from: '59171234567', id: 'wamid.CANAL1', timestamp: '1', type: 'text', text: { body: 'hola' } }]));
    assert.equal(r.statusCode, 200);
    const n = (telefono: string): any => ({ id: 1, condominio_id: t.cond, telefono, texto: 'x', plantilla: null, parametros: null, intentos: 1 });
    assert.equal(await comoWorker(t.pool, (c) => canalPara(c, n('+59171234567'))), whatsapp);
    assert.equal(await comoWorker(t.pool, (c) => canalPara(c, n('+59170000001'))), simulador);
    process.env.NUMEROS_WHATSAPP = '+59170000001';
    assert.equal(await comoWorker(t.pool, (c) => canalPara(c, n('+59170000001'))), whatsapp);
  } finally {
    delete process.env.CANAL_SALIDA;
    delete process.env.NUMEROS_WHATSAPP;
  }
});
