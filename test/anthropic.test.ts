// Proveedor Claude contra un servidor falso que habla el formato real de la Messages API:
// verifica lo que enviamos (formato, razonamiento devuelto sin cambios, caché) y cómo traducimos lo que vuelve.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import * as claude from '../src/ia/proveedores/anthropic.ts';
import * as llm from '../src/ia/llm.ts';
import { paraRol } from '../src/ia/herramientas.ts';
import { costoMicroUsd } from '../src/ia/precios.ts';
import { prepararDemo, TEL } from './ayuda.ts';
import { encolarMensaje, reclamar } from '../src/mensajeria/entrada.ts';
import { manejarMensaje } from '../src/ia/router.ts';

let servidor: http.Server;
let recibidas: { url: string; headers: any; body: any }[] = [];
let guion: { status: number; body: any }[] = [];

const msg = (content: any[], usage: any = {}, stop_reason = 'end_turn', extra: any = {}) => ({
  status: 200,
  body: {
    id: 'msg_01Prueba', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content, stop_reason, stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...usage }, ...extra,
  },
});
const falla = (status: number, tipo: string, message: string) => ({ status, body: { type: 'error', error: { type: tipo, message } } });

before(async () => {
  servidor = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      recibidas.push({ url: req.url!, headers: req.headers, body: b ? JSON.parse(b) : {} });
      const r = guion.length > 1 ? guion.shift()! : guion[0];
      res.writeHead(r.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(r.body));
    });
  });
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(servidor.address() as any).port}`;
  process.env.ANTHROPIC_API_KEY = 'sk-ant-de-prueba';
  process.env.IA_BACKOFF_MS = '1';
  process.env.IA_REINTENTOS = '1';
});
beforeEach(() => {
  recibidas = [];
  guion = [msg([{ type: 'text', text: 'ok' }])];
  llm._reiniciarPausas();
  llm._usarProveedores(null);
  delete process.env.LLM_PROVIDERS;
  process.env.ANTHROPIC_API_KEY = 'sk-ant-de-prueba';
});
after(async () => {
  llm._usarProveedores(null);
  await new Promise((r) => servidor.close(r));
});

test('la petición lleva el formato de Claude: modelo, herramientas, caché y esfuerzo; sin parámetros que dan 400', async () => {
  const herramientas = paraRol('residente');
  await claude.generar({ system: 'SISTEMA', mensajes: [{ rol: 'usuario', texto: 'hola' }], herramientas });
  const r = recibidas[0];
  assert.equal(r.url, '/v1/messages');
  assert.ok(r.headers['x-api-key'] === 'sk-ant-de-prueba' || r.headers.authorization === 'Bearer sk-ant-de-prueba', 'la clave viaja en el encabezado de autenticación del SDK');
  const b = r.body;
  assert.equal(b.model, 'claude-haiku-5-5');
  assert.equal(b.max_tokens, 4096);
  assert.equal(b.system, 'SISTEMA');
  assert.deepEqual(b.messages, [{ role: 'user', content: 'hola' }]);
  assert.equal(b.tools.length, herramientas.length);
  assert.equal(b.tools[0].name, herramientas[0].nombre);
  assert.equal(b.tools[0].input_schema.type, 'object');
  assert.deepEqual(b.cache_control, { type: 'ephemeral' });
  assert.deepEqual(b.output_config, { effort: 'medium' });
  for (const k of ['temperature', 'top_p', 'top_k', 'thinking', 'tool_choice']) assert.ok(!(k in b), `no debe enviar ${k}`);
});

test('con herramientas: devuelve las llamadas y el razonamiento vuelve SIN CAMBIOS en la siguiente vuelta', async () => {
  const pensamiento = { type: 'thinking', thinking: '', signature: 'EqQBCkYIARgC' };
  const contenido1 = [pensamiento, { type: 'text', text: 'Voy a consultar.' }, { type: 'tool_use', id: 'toolu_01A', name: 'buscarFaq', input: { pregunta: 'piscina' } }];
  guion = [msg(contenido1, { input_tokens: 100, output_tokens: 30, cache_creation_input_tokens: 5000 }, 'tool_use'), msg([{ type: 'text', text: 'La piscina abre a las 8.' }], { input_tokens: 150, cache_read_input_tokens: 5000, output_tokens: 20 })];
  const mensajes: any[] = [{ rol: 'usuario', texto: 'a qué hora abre la piscina?' }];

  const r1 = await claude.generar({ system: 'S', mensajes, herramientas: paraRol('residente') });
  assert.equal(r1.texto, 'Voy a consultar.');
  assert.deepEqual(r1.llamadas, [{ id: 'toolu_01A', nombre: 'buscarFaq', args: { pregunta: 'piscina' } }]);
  assert.deepEqual(r1.uso, { entrada: 100, salida: 30, cache: 0, escritura: 5000 });
  assert.equal(r1.crudo.proveedor, 'anthropic');

  mensajes.push({ rol: 'asistente', texto: r1.texto, llamadas: r1.llamadas, crudo: r1.crudo });
  mensajes.push({ rol: 'herramienta', resultados: [{ id: 'toolu_01A', nombre: 'buscarFaq', resultado: { ok: true, data: [{ p: 'piscina', r: '8 a 20' }] } }] });
  const r2 = await claude.generar({ system: 'S', mensajes, herramientas: paraRol('residente') });
  assert.equal(r2.texto, 'La piscina abre a las 8.');
  assert.deepEqual(r2.uso, { entrada: 150, salida: 20, cache: 5000, escritura: 0 });

  const m = recibidas[1].body.messages;
  assert.deepEqual(m[1], { role: 'assistant', content: contenido1 }, 'el turno del asistente se reenvía tal cual, con el bloque de razonamiento');
  assert.deepEqual(m[2], { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_01A', content: JSON.stringify([{ p: 'piscina', r: '8 a 20' }]) }] });
});

test('varias herramientas a la vez: todos los resultados van en UN solo mensaje, y los errores se marcan', async () => {
  const mensajes: any[] = [
    { rol: 'usuario', texto: 'hola' },
    { rol: 'asistente', texto: '', llamadas: [{ id: 'a1', nombre: 'misReservas', args: {} }, { id: 'a2', nombre: 'crearReserva', args: {} }] },
    { rol: 'herramienta', resultados: [
      { id: 'a1', nombre: 'misReservas', resultado: { ok: true, data: [] } },
      { id: 'a2', nombre: 'crearReserva', resultado: { ok: false, error: 'Ese horario ya está ocupado.' } },
    ] },
  ];
  await claude.generar({ system: 'S', mensajes, herramientas: [] });
  const m = recibidas[0].body.messages;
  assert.equal(m.length, 3);
  assert.deepEqual(m[2].content[0], { type: 'tool_result', tool_use_id: 'a1', content: '[]' });
  assert.deepEqual(m[2].content[1], { type: 'tool_result', tool_use_id: 'a2', content: JSON.stringify({ error: 'Ese horario ya está ocupado.' }), is_error: true });
  assert.ok(!('tools' in recibidas[0].body), 'sin herramientas no se envía el campo');
});

test('si el turno anterior vino de Gemini, se reconstruye con ids válidos y coherentes', async () => {
  const mensajes: any[] = [
    { rol: 'usuario', texto: 'hola' },
    { rol: 'asistente', texto: 'consulto', llamadas: [{ id: 'local:0/x', nombre: 'buscarFaq', args: { pregunta: 'a' } }], crudo: { proveedor: 'gemini', parts: [{ text: 'x', thoughtSignature: 'zzz' }] } },
    { rol: 'herramienta', resultados: [{ id: 'local:0/x', nombre: 'buscarFaq', resultado: { ok: true, data: 1 } }] },
  ];
  await claude.generar({ system: 'S', mensajes, herramientas: [] });
  const [, a, t] = recibidas[0].body.messages;
  assert.deepEqual(a.content, [{ type: 'text', text: 'consulto' }, { type: 'tool_use', id: 'local_0_x', name: 'buscarFaq', input: { pregunta: 'a' } }]);
  assert.equal(t.content[0].tool_use_id, 'local_0_x');
});

test('errores de la API se traducen a los códigos que entiende el sistema', async () => {
  const casos: [any, string][] = [
    [falla(429, 'rate_limit_error', 'rate limit'), 'CUOTA'],
    [falla(529, 'overloaded_error', 'Overloaded'), 'SATURADO'],
    [falla(401, 'authentication_error', 'invalid x-api-key'), 'CLAVE_INVALIDA'],
    [falla(400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing.'), 'SIN_SALDO'],
    [falla(400, 'invalid_request_error', 'messages: first message must use the "user" role'), 'OTRO'],
  ];
  for (const [respuesta, codigo] of casos) {
    guion = [respuesta];
    await assert.rejects(claude.generar({ system: 'S', mensajes: [{ rol: 'usuario', texto: 'hola' }] }), (e: any) => e.codigo === codigo, `esperaba ${codigo}`);
  }
});

test('sin ANTHROPIC_API_KEY falla con SIN_CLAVE sin llamar a la red', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  await assert.rejects(claude.generar({ system: 'S', mensajes: [{ rol: 'usuario', texto: 'hola' }] }), (e: any) => e.codigo === 'SIN_CLAVE');
  assert.equal(recibidas.length, 0);
});

test('un rechazo de seguridad del modelo se contesta con amabilidad, sin llamadas ni silencio', async () => {
  guion = [msg([], {}, 'refusal', { stop_details: { type: 'refusal', category: 'general_harms', explanation: null } })];
  const r = await claude.generar({ system: 'S', mensajes: [{ rol: 'usuario', texto: 'hola' }] });
  assert.match(r.texto, /no te puedo ayudar/);
  assert.deepEqual(r.llamadas, []);
});

test('en la cadena: Claude sin saldo pasa a otro proveedor y se salta unos minutos (cortacircuitos)', async () => {
  process.env.LLM_PROVIDERS = 'anthropic,simulado';
  guion = [falla(400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.')];
  const a = await llm.generar({ system: 'S', mensajes: [{ rol: 'usuario', texto: 'hola' }] });
  assert.match(a.texto, /simulada/);
  assert.equal(recibidas.length, 1);
  const b = await llm.generar({ system: 'S', mensajes: [{ rol: 'usuario', texto: 'hola otra vez' }] });
  assert.match(b.texto, /simulada/);
  assert.equal(recibidas.length, 1, 'no vuelve a llamar a Anthropic mientras está en pausa');
});

test('en la cadena: un 429 se reintenta y, si sigue, responde el respaldo', async () => {
  process.env.LLM_PROVIDERS = 'anthropic,simulado';
  guion = [falla(429, 'rate_limit_error', 'rate limit')];
  const r = await llm.generar({ system: 'S', mensajes: [{ rol: 'usuario', texto: 'hola' }] });
  assert.match(r.texto, /simulada/);
  assert.ok(recibidas.length >= 2, 'hubo reintentos antes de cambiar de proveedor');
});

test('precios: Haiku 5.5 con caché y con prompt largo', () => {
  // 100 nuevos + 5.000 escritos a caché (x1,25) + 30 de salida
  assert.equal(costoMicroUsd('claude-haiku-5-5', 100, 30, 0, 5000), 100 * 0.1 + 5000 * 0.1 * 1.25 + 30 * 0.5);
  // 5.000 leídos de caché a 0,1x
  assert.equal(costoMicroUsd('claude-haiku-5-5', 100, 30, 5000, 0), 100 * 0.1 + 5000 * 0.1 * 0.1 + 30 * 0.5);
  // por encima de 100.000 tokens rige la tarifa larga (0,50 / 2,50)
  assert.equal(costoMicroUsd('claude-haiku-5-5', 200_000, 1000, 0, 0), 200_000 * 0.5 + 1000 * 2.5);
  assert.equal(costoMicroUsd('modelo-desconocido', 1000, 1000), 0);
});

test('recorrido completo con Claude: mensaje de un residente → herramienta del dominio → respuesta guardada y gasto registrado', async () => {
  const t = await prepararDemo(10);
  try {
    await t.reiniciar();
    process.env.LLM_PROVIDERS = 'anthropic';
    guion = [
      msg([{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'tool_use', id: 'toolu_9', name: 'buscarFaq', input: { pregunta: 'mascotas' } }],
        { input_tokens: 800, output_tokens: 40, cache_creation_input_tokens: 6000 }, 'tool_use'),
      msg([{ type: 'text', text: 'Sí, se permiten mascotas con correa en áreas comunes. 🐶' }], { input_tokens: 900, output_tokens: 25, cache_read_input_tokens: 6000 }),
    ];
    await encolarMensaje(t.cond, { telefono: TEL.CARLA, texto: 'se permiten mascotas?' }, t.pool);
    const m = await reclamar(t.pool);
    assert.ok(m);
    await manejarMensaje(m, t.pool);

    assert.equal(recibidas.length, 2, 'una vuelta con herramienta + la respuesta final');
    const resultado = recibidas[1].body.messages.at(-1);
    assert.equal(resultado.role, 'user');
    assert.equal(resultado.content[0].tool_use_id, 'toolu_9');
    assert.ok(!resultado.content[0].is_error);
    assert.match(resultado.content[0].content, /mascota/i, 'la herramienta devolvió la respuesta de las preguntas frecuentes');
    assert.equal(recibidas[1].body.messages[1].content[0].type, 'thinking', 'el razonamiento se devolvió intacto');
    assert.match(recibidas[0].body.system, /Carla/, 'el prompt identifica a quien escribe');

    assert.deepEqual((await t.salidas(TEL.CARLA)).map((x) => x.texto), ['Sí, se permiten mascotas con correa en áreas comunes. 🐶']);
    const { rows } = await t.pool.query(`SELECT proveedor, modelo, ok, tokens_cache FROM uso_ia ORDER BY id`);
    assert.deepEqual(rows, [
      { proveedor: 'anthropic', modelo: 'claude-haiku-5-5', ok: true, tokens_cache: 0 },
      { proveedor: 'anthropic', modelo: 'claude-haiku-5-5', ok: true, tokens_cache: 6000 },
    ]);
  } finally {
    await t.cerrar();
  }
});
