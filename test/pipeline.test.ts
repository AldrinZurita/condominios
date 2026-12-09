// Prueba del recorrido completo con Postgres real y una IA de mentira:
// mensaje entrante → cola → worker → identificar/límite/comandos/agente → bandeja de salida → canal.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { prepararDemo, TEL } from './ayuda.ts';
import { encolarMensaje, iniciarWorkerEntrada, reclamar, cerrarColgados } from '../src/mensajeria/entrada.ts';
import { iniciarWorkerSalida, registrarCanal } from '../src/mensajeria/salida.ts';
import { _usarProveedores, errorLLM } from '../src/ia/llm.ts';
import type { ProveedorLLM } from '../src/ia/llm.ts';
import { invalidarConfig } from '../src/contexto.ts';

process.env.IA_BACKOFF_MS = '1';
process.env.COLA_SONDEO_MS = '20';
process.env.SALIDA_BACKOFF_S = '0.01';

let t: Awaited<ReturnType<typeof prepararDemo>>;
let entrada: ReturnType<typeof iniciarWorkerEntrada>;
let salida: ReturnType<typeof iniciarWorkerSalida>;

const ultimoTexto = (mensajes: any[]) => {
  const u = [...mensajes].reverse().find((m) => m.rol === 'usuario');
  return String(u?.texto || '').split('\n').pop() as string;
};
const eco = (nombre = 'eco', espera = 0, alLlamar?: (txt: string) => void | Promise<void>, alTerminar?: (txt: string) => void): ProveedorLLM => ({
  nombre, modelo: () => 'prueba',
  async generar({ mensajes }) {
    const txt = ultimoTexto(mensajes);
    await alLlamar?.(txt);
    if (espera) await new Promise((r) => setTimeout(r, Math.random() * espera));
    alTerminar?.(txt);
    return { texto: `eco: ${txt}`, llamadas: [], uso: { entrada: 1000, salida: 100, cache: 0 } };
  },
});

async function esperarCola(ms = 20_000) {
  const fin = Date.now() + ms;
  for (;;) {
    const { rows } = await t.pool.query(
      `SELECT (SELECT count(*) FROM mensajes WHERE estado_proceso IN ('pendiente','procesando')) +
              (SELECT count(*) FROM notificaciones WHERE estado IN ('pendiente','enviando')) AS n`);
    if (Number(rows[0].n) === 0) return;
    if (Date.now() > fin) throw new Error('la cola no se vació a tiempo');
    await new Promise((r) => setTimeout(r, 25));
  }
}
const respuestas = async (tel: string) =>
  (await t.pool.query(`SELECT texto FROM mensajes WHERE telefono = $1 AND direccion = 'saliente' ORDER BY id`, [tel])).rows.map((r) => r.texto as string);

before(async () => {
  t = await prepararDemo(40);
  entrada = iniciarWorkerEntrada({ pool: t.pool, concurrencia: 8 });
  salida = iniciarWorkerSalida({ pool: t.pool, concurrencia: 3 });
});
beforeEach(async () => {
  await t.reiniciar();
  await t.pool.query(`UPDATE condominios SET politicas = politicas - 'max_mensajes_hora'`);
  invalidarConfig();
  _usarProveedores([eco()]);
});
after(async () => {
  await entrada.detener();
  await salida.detener();
  _usarProveedores(null);
  await t.cerrar();
});

test('un mensaje llega, se responde una vez y queda registrado', async () => {
  await encolarMensaje(t.cond, { telefono: TEL.CARLA, texto: 'hola' }, t.pool);
  await esperarCola();
  assert.deepEqual(await respuestas(TEL.CARLA), ['eco: hola']);
  const { rows } = await t.pool.query(`SELECT estado_proceso, rol, intentos FROM mensajes WHERE direccion = 'entrante'`);
  assert.deepEqual(rows[0], { estado_proceso: 'hecho', rol: 'residente', intentos: 1 });
});

test('si WhatsApp reenvía el mismo mensaje, no se procesa dos veces', async () => {
  const r = await Promise.all([1, 2, 3, 4].map(() => encolarMensaje(t.cond, { telefono: TEL.CARLA, texto: 'repetido', waMessageId: 'wamid.X1' }, t.pool)));
  assert.equal(r.filter((x) => !x.duplicado).length, 1);
  await esperarCola();
  assert.equal((await respuestas(TEL.CARLA)).length, 1);
});

test('los mensajes de una misma persona se atienden en orden, uno a la vez, aunque haya muchos workers', async () => {
  const activos = new Map<string, number>();
  let solapes = 0;
  _usarProveedores([eco('eco', 30, (txt) => {
    const tel = txt.split('#')[0];
    const n = (activos.get(tel) || 0) + 1;
    activos.set(tel, n);
    if (n > 1) solapes++;
  }, (txt) => {
    const tel = txt.split('#')[0];
    activos.set(tel, (activos.get(tel) || 1) - 1);
  })]);
  const tels = [TEL.CARLA, TEL.JORGE, TEL.LUCIA];
  for (let i = 0; i < 6; i++) for (const tel of tels) await encolarMensaje(t.cond, { telefono: tel, texto: `${tel}#${i}` }, t.pool);
  await esperarCola();
  assert.equal(solapes, 0, 'nunca dos mensajes de la misma persona a la vez');
  for (const tel of tels) assert.deepEqual(await respuestas(tel), [0, 1, 2, 3, 4, 5].map((i) => `eco: ${tel}#${i}`));
});

test('límite por residente: pasado el tope no se llama a la IA y se avisa una sola vez', async () => {
  await t.pool.query(`UPDATE condominios SET politicas = politicas || '{"max_mensajes_hora": 3}'`);
  invalidarConfig();
  let llamadas = 0;
  _usarProveedores([eco('eco', 0, () => { llamadas++; })]);
  for (let i = 0; i < 7; i++) await encolarMensaje(t.cond, { telefono: TEL.CARLA, texto: `m${i}` }, t.pool);
  await esperarCola();
  assert.equal(llamadas, 3);
  const r = await respuestas(TEL.CARLA);
  assert.equal(r.length, 4);
  assert.match(r[3], /muchos mensajes/);
  // la caseta no tiene tope
  for (let i = 0; i < 5; i++) await encolarMensaje(t.cond, { telefono: TEL.CASETA, texto: `hola ${i}` }, t.pool);
  await esperarCola();
  assert.equal((await respuestas(TEL.CASETA)).filter((x) => /muchos mensajes/.test(x)).length, 0);
});

test('si el proveedor principal se queda sin cuota, responde el de respaldo y se registra todo en uso_ia', async () => {
  const sinCuota: ProveedorLLM = { nombre: 'principal', modelo: () => 'x', async generar() { throw errorLLM('CUOTA', '429'); } };
  _usarProveedores([sinCuota, eco('respaldo')]);
  await encolarMensaje(t.cond, { telefono: TEL.JORGE, texto: 'hola' }, t.pool);
  await esperarCola();
  assert.deepEqual(await respuestas(TEL.JORGE), ['eco: hola']);
  const { rows } = await t.pool.query(`SELECT proveedor, ok, tokens_entrada FROM uso_ia ORDER BY id`);
  assert.equal(rows.filter((r) => r.proveedor === 'principal' && !r.ok).length, 3, '1 intento + 2 reintentos');
  assert.deepEqual(rows.at(-1), { proveedor: 'respaldo', ok: true, tokens_entrada: 1000 });
});

test('un 429 pasajero se resuelve con reintento, sin cambiar de proveedor', async () => {
  let n = 0;
  const flojo: ProveedorLLM = { nombre: 'flojo', modelo: () => 'x', async generar() { if (n++ === 0) throw errorLLM('CUOTA', '429'); return { texto: 'ya', llamadas: [] }; } };
  _usarProveedores([flojo, eco('respaldo')]);
  await encolarMensaje(t.cond, { telefono: TEL.JORGE, texto: 'hola' }, t.pool);
  await esperarCola();
  assert.deepEqual(await respuestas(TEL.JORGE), ['ya']);
});

test('si todos los proveedores fallan, la persona recibe un aviso amable (no silencio)', async () => {
  const roto: ProveedorLLM = { nombre: 'roto', modelo: () => 'x', async generar() { throw errorLLM('SATURADO', '503'); } };
  _usarProveedores([roto]);
  await encolarMensaje(t.cond, { telefono: TEL.JORGE, texto: 'hola' }, t.pool);
  await esperarCola();
  assert.match((await respuestas(TEL.JORGE))[0], /saturado/);
});

test('el agente usa herramientas del dominio y registra tokens y costo', async () => {
  let vuelta = 0;
  const conHerramienta: ProveedorLLM = {
    nombre: 'h', modelo: () => 'claude-haiku-5-5',
    async generar({ mensajes }) {
      if (vuelta++ === 0) return { texto: '', llamadas: [{ id: '1', nombre: 'buscarFaq', args: { pregunta: 'piscina horario' } }], uso: { entrada: 5000, salida: 50, cache: 0 } };
      const res = mensajes.at(-1).resultados[0];
      return { texto: `herramienta ${res.nombre} ok=${res.resultado.ok}`, llamadas: [], uso: { entrada: 6000, salida: 80, cache: 0 } };
    },
  };
  _usarProveedores([conHerramienta]);
  await encolarMensaje(t.cond, { telefono: TEL.CARLA, texto: 'a qué hora abre la piscina?' }, t.pool);
  await esperarCola();
  assert.deepEqual(await respuestas(TEL.CARLA), ['herramienta buscarFaq ok=true']);
  const { rows } = await t.pool.query(`SELECT sum(tokens_entrada)::int AS e, sum(costo_microusd)::int AS c, count(*)::int AS n FROM uso_ia`);
  assert.deepEqual(rows[0], { e: 11000, c: 1165, n: 2 });
});

test('el gasto con caché de prompt se registra bien (tokens nuevos, leídos de caché y costo)', async () => {
  const conCache: ProveedorLLM = {
    nombre: 'claude', modelo: () => 'claude-haiku-5-5',
    async generar() { return { texto: 'ok', llamadas: [], uso: { entrada: 100, salida: 30, cache: 5000, escritura: 2000 } }; },
  };
  _usarProveedores([conCache]);
  await encolarMensaje(t.cond, { telefono: TEL.CARLA, texto: 'hola' }, t.pool);
  await esperarCola();
  const { rows } = await t.pool.query(`SELECT tokens_entrada, tokens_salida, tokens_cache, costo_microusd FROM uso_ia`);
  // 100 nuevos + 2.000 escritos (x1,25) + 5.000 leídos (x0,1) a US$0,10/M, y 30 de salida a US$0,50/M
  assert.deepEqual(rows[0], { tokens_entrada: 2100, tokens_salida: 30, tokens_cache: 5000, costo_microusd: Math.round(100 * 0.1 + 2000 * 0.1 * 1.25 + 5000 * 0.1 * 0.1 + 30 * 0.5) });
});

test('comandos de la administración usan el estado guardado en la base (comunicado + "sí")', async () => {
  await encolarMensaje(t.cond, { telefono: TEL.ADMIN, texto: 'comunicado: Mañana corte de agua de 9 a 13' }, t.pool);
  await esperarCola();
  assert.match((await respuestas(TEL.ADMIN))[0], /¿Lo envío\?/);
  await encolarMensaje(t.cond, { telefono: TEL.ADMIN, texto: 'sí' }, t.pool);
  await esperarCola();
  assert.match((await respuestas(TEL.ADMIN))[1], /Comunicado enviado/);
  assert.ok((await respuestas(TEL.CARLA)).some((x) => /corte de agua/.test(x)), 'los residentes reciben el comunicado');
});

test('un mensaje que quedó "procesando" por una caída vuelve a la cola; tras 3 intentos queda fallido y se avisa', async () => {
  process.env.ENTRADA_LEASE_S = '0.05';
  try {
    await entrada.detener();
    const { id } = await encolarMensaje(t.cond, { telefono: TEL.JORGE, texto: 'hola' }, t.pool);
    // simula un worker que murió: reclama y nunca termina
    for (let i = 1; i <= 3; i++) {
      const m = await reclamar(t.pool);
      assert.equal(m?.id, id, `reclamo ${i}`);
      assert.equal(m?.intentos, i);
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.equal(await reclamar(t.pool), null, 'agotó los intentos');
    assert.equal(await cerrarColgados(t.pool), 1);
    const { rows } = await t.pool.query('SELECT estado_proceso FROM mensajes WHERE id = $1', [id]);
    assert.equal(rows[0].estado_proceso, 'fallido');
    assert.equal((await t.pool.query(`SELECT count(*)::int AS n FROM notificaciones WHERE telefono = $1`, [TEL.JORGE])).rows[0].n, 1);
  } finally {
    delete process.env.ENTRADA_LEASE_S;
    entrada = iniciarWorkerEntrada({ pool: t.pool, concurrencia: 8 });
  }
});

test('salida: un canal que falla se reintenta, conserva el orden y al final queda "fallida"', async () => {
  const intentos = new Map<string, number>();
  const porTexto = new Map<string, number>();
  let intentosDeRotaAlEnviarDespues = 0;
  const enviados: string[] = [];
  registrarCanal({
    nombre: 'inestable',
    async enviar(_c, n) {
      const k = String(n.id);
      intentos.set(k, (intentos.get(k) || 0) + 1);
      porTexto.set(n.texto!, intentos.get(k)!);
      if (n.texto === 'despues') intentosDeRotaAlEnviarDespues = porTexto.get('rota') || 0;
      if (n.texto === 'rota') throw new Error('Meta rechazó el mensaje');
      if (n.texto === 'a' && intentos.get(k)! < 3) throw new Error('timeout');
      enviados.push(`${n.telefono}:${n.texto}`);
    },
  });
  process.env.CANAL_SALIDA = 'inestable';
  try {
    const c = (tel: string, texto: string) => t.pool.query(`INSERT INTO notificaciones (condominio_id, telefono, texto) VALUES ($1, $2, $3)`, [t.cond, tel, texto]);
    await c(TEL.CARLA, 'a'); await c(TEL.CARLA, 'b'); await c(TEL.JORGE, 'x'); await c(TEL.LUCIA, 'rota'); await c(TEL.LUCIA, 'despues');
    const fin = Date.now() + 15_000;
    while (Date.now() < fin && (await t.pool.query(`SELECT 1 FROM notificaciones WHERE estado IN ('pendiente','enviando') LIMIT 1`)).rowCount) await new Promise((r) => setTimeout(r, 25));
    assert.ok(enviados.indexOf('+59170000001:a') < enviados.indexOf('+59170000001:b'), 'b no adelanta a a');
    assert.ok(enviados.includes('+59170000002:x'), 'otros teléfonos no esperan');
    const { rows } = await t.pool.query(`SELECT texto, estado, intentos FROM notificaciones ORDER BY id`);
    assert.deepEqual(rows.find((r) => r.texto === 'a'), { texto: 'a', estado: 'enviada', intentos: 3 });
    assert.deepEqual(rows.find((r) => r.texto === 'rota'), { texto: 'rota', estado: 'fallida', intentos: 5 });
    assert.equal(intentosDeRotaAlEnviarDespues, 5, 'el siguiente mensaje de la misma persona espera a que la rota se agote');
    assert.equal(rows.find((r) => r.texto === 'despues').estado, 'enviada', 'una vez fallida, ya no bloquea a la persona');
  } finally {
    delete process.env.CANAL_SALIDA;
  }
});
