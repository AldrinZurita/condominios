// Pruebas del esquema contra un PostgreSQL real. Requiere DATABASE_URL (por defecto localhost:5433/condo)
// con las migraciones aplicadas. Crean y borran sus propios condominios de prueba.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { crearPool, enCondominio } from '../conexion.ts';
import { importarDemo } from '../importar-demo.ts';

const pool = crearPool(undefined, 30);
let A;       // condominio de demo (Condominio Demo)
let B;       // segundo condominio, vacío
let ids;     // ids útiles de A

before(async () => {
  A = await importarDemo(pool);
  await pool.query("DELETE FROM condominios WHERE slug = 'otro-condo'");
  B = (await pool.query("INSERT INTO condominios (slug, nombre, ciudad, tipo) VALUES ('otro-condo', 'Otro Condominio', 'Santa Cruz', 'edificio') RETURNING id")).rows[0].id;
  ids = await enCondominio(pool, A, async (c): Promise<any> => {
    const q = async (sql: string, p?: any[]) => (await c.query(sql, p)).rows[0].id;
    return {
      churr: await q("SELECT id FROM areas WHERE nombre = 'Churrasquera 1'", []),
      salon: await q("SELECT id FROM areas WHERE nombre = 'Salón de eventos'", []),
      unidad: await q("SELECT id FROM unidades WHERE codigo = 'Mz 1 - Casa 3'", []),
      jorge: await q("SELECT id FROM unidades WHERE codigo = 'Mz 2 - Casa 7'", []),
    };
  });
  await pool.query("DELETE FROM reservas WHERE fecha >= '2030-01-01'");
});

after(async () => {
  await pool.query("DELETE FROM condominios WHERE slug = 'otro-condo'");
  await pool.end();
});

const reservar = (cond, area, unidad, fecha, inicio, fin, estado = 'confirmada') =>
  enCondominio(pool, cond, (c) => c.query(
    `INSERT INTO reservas (condominio_id, codigo, unidad_id, area_id, fecha, inicio, fin, estado)
     VALUES ($1, siguiente_codigo('R'), $2, $3, $4, $5, $6, $7) RETURNING codigo`, [cond, unidad, area, fecha, inicio, fin, estado]));

test('importa el demo completo: 48 unidades, 70 personas, mora de Jorge = Bs 700', async () => {
  const r = await enCondominio(pool, A, async (c) => ({
    unidades: (await c.query('SELECT count(*)::int n FROM unidades')).rows[0].n,
    personas: (await c.query('SELECT count(*)::int n FROM personas')).rows[0].n,
    mora: (await c.query("SELECT meses::int, saldo_centavos::int FROM unidades_mora WHERE codigo = 'Mz 2 - Casa 7'")).rows[0],
    enMora: (await c.query('SELECT count(*)::int n FROM unidades_mora WHERE meses > 0')).rows[0].n,
  }));
  assert.equal(r.unidades, 48);
  assert.equal(r.personas, 70);
  assert.deepEqual(r.mora, { meses: 2, saldo_centavos: 70000 });
  assert.equal(r.enMora, 8);
});

test('RLS: un condominio no ve ni escribe datos de otro', async () => {
  const enB = await enCondominio(pool, B, async (c) => ({
    unidades: (await c.query('SELECT count(*)::int n FROM unidades')).rows[0].n,
    reservas: (await c.query('SELECT count(*)::int n FROM reservas')).rows[0].n,
    condos: (await c.query('SELECT count(*)::int n FROM condominios')).rows[0].n,
  }));
  assert.deepEqual(enB, { unidades: 0, reservas: 0, condos: 1 });

  // Sin condominio fijado no se ve nada
  const c = await pool.connect();
  try {
    await c.query('SET ROLE condo_app');
    assert.equal((await c.query('SELECT count(*)::int n FROM unidades')).rows[0].n, 0);
    await c.query('RESET ROLE');
  } finally { c.release(); }

  // Insertar con el condominio_id de otro falla (WITH CHECK)
  await assert.rejects(enCondominio(pool, B, (cx) => cx.query("INSERT INTO unidades (condominio_id, codigo) VALUES ($1, 'Intruso')", [A])), /row-level security/);
});

test('la FK compuesta impide una reserva del condominio B sobre la unidad/área de A', async () => {
  // B crea una reserva que apunta a la unidad y área de A: aunque B sea el condominio activo, A no existe para él.
  await assert.rejects(reservar(B, ids.churr, ids.unidad, '2030-01-02', '12:00', '17:00'), /violates foreign key|row-level security/);
});

test('no se puede leer el número de WhatsApp directo, solo resolver el condominio', async () => {
  await assert.rejects(enCondominio(pool, A, (c) => c.query('SELECT * FROM whatsapp_numeros')), /permission denied/);
  const c = await pool.connect();
  try {
    await c.query('SET ROLE condo_app');
    assert.equal((await c.query("SELECT resolver_condominio('demo-phone-number-id') id")).rows[0].id, A);
    assert.equal((await c.query("SELECT resolver_condominio('desconocido') id")).rows[0].id, null);
    await c.query('RESET ROLE');
  } finally { c.release(); }
});

test('CONCURRENCIA: 60 personas reservan el mismo horario a la vez → solo una lo logra', async () => {
  const intentos = await Promise.allSettled(Array.from({ length: 60 }, () => reservar(A, ids.churr, ids.unidad, '2030-01-05', '19:00', '23:00')));
  const ok = intentos.filter((r) => r.status === 'fulfilled');
  const fallos = intentos.filter((r) => r.status === 'rejected');
  assert.equal(ok.length, 1);
  assert.equal(fallos.length, 59);
  assert.ok(fallos.every((f) => f.reason.code === '23P01'), 'todas las perdedoras fallan por solape (23P01)');
});

test('horarios contiguos no chocan, y una reserva cancelada libera el horario', async () => {
  await reservar(A, ids.churr, ids.unidad, '2030-01-06', '12:00', '17:00');
  await reservar(A, ids.churr, ids.unidad, '2030-01-06', '17:00', '19:00');       // pegado: permitido
  await assert.rejects(reservar(A, ids.churr, ids.unidad, '2030-01-06', '16:00', '18:00'), /reservas_sin_solape/);
  await enCondominio(pool, A, (c) => c.query("UPDATE reservas SET estado = 'cancelada' WHERE area_id = $1 AND fecha = '2030-01-06' AND inicio = '12:00'", [ids.churr]));
  await reservar(A, ids.churr, ids.unidad, '2030-01-06', '12:00', '17:00');       // ya libre
});

test('un evento que cruza la medianoche (19:00–02:00) bloquea el inicio del día siguiente', async () => {
  await reservar(A, ids.salon, ids.unidad, '2030-01-10', '19:00', '02:00');
  await assert.rejects(reservar(A, ids.salon, ids.jorge, '2030-01-11', '01:00', '03:00'), /reservas_sin_solape/);
  await reservar(A, ids.salon, ids.jorge, '2030-01-11', '10:00', '18:00');        // el día siguiente en su horario normal sí
});

test('CONCURRENCIA: 300 códigos pedidos a la vez son únicos y consecutivos', async () => {
  const antes = await enCondominio(pool, A, async (c) => Number((await c.query("SELECT valor FROM contadores WHERE prefijo = 'V'")).rows[0]?.valor ?? 0));
  const codigos = await Promise.all(Array.from({ length: 300 }, () => enCondominio(pool, A, async (c) => (await c.query("SELECT siguiente_codigo('V') AS c")).rows[0].c)));
  assert.equal(new Set(codigos).size, 300);
  const numeros = codigos.map((x) => Number(x.split('-')[1])).sort((a, b) => a - b);
  assert.equal(numeros[0], antes + 1);
  assert.equal(numeros.at(-1), antes + 300);
});

test('el webhook de Meta reintentado 25 veces guarda un solo mensaje', async () => {
  const wa = 'wamid.PRUEBA-' + Date.now();
  const res = await Promise.all(Array.from({ length: 25 }, () => enCondominio(pool, A, (c) => c.query(
    `INSERT INTO mensajes (condominio_id, telefono, direccion, texto, wa_message_id) VALUES ($1, '+59170000001', 'entrante', 'hola', $2)
     ON CONFLICT (wa_message_id) WHERE wa_message_id IS NOT NULL DO NOTHING`, [A, wa]))));
  assert.equal(res.filter((r) => r.rowCount === 1).length, 1);
});

test('CONCURRENCIA: 10 workers reparten 200 notificaciones sin repetir ni perder ninguna', async () => {
  await enCondominio(pool, A, async (c) => {
    await c.query("DELETE FROM notificaciones");
    await c.query("INSERT INTO notificaciones (condominio_id, telefono, texto) SELECT $1, '+5917000' || g, 'aviso ' || g FROM generate_series(1, 200) g", [A]);
  });
  const tomadas = [];
  const worker = async () => {
    for (;;) {
      const lote = await enCondominio(pool, A, async (c) => (await c.query(
        `UPDATE notificaciones SET estado = 'enviada', enviada_en = now(), intentos = intentos + 1
         WHERE id IN (SELECT id FROM notificaciones WHERE estado = 'pendiente' AND proximo_intento <= now()
                      ORDER BY id LIMIT 7 FOR UPDATE SKIP LOCKED) RETURNING id`)).rows);
      if (!lote.length) return;
      tomadas.push(...lote.map((r) => r.id));
    }
  };
  await Promise.all(Array.from({ length: 10 }, worker));
  assert.equal(tomadas.length, 200);
  assert.equal(new Set(tomadas).size, 200);
});

test('RENDIMIENTO: 1.000 reservas simultáneas en horarios distintos (informativo)', async () => {
  const t0 = performance.now();
  const dias = Array.from({ length: 1000 }, (_, i) => new Date(Date.UTC(2031, 0, 1 + i)).toISOString().slice(0, 10));
  const res = await Promise.allSettled(dias.map((d) => reservar(A, ids.churr, ids.unidad, d, '12:00', '17:00')));
  const ms = performance.now() - t0;
  assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1000);
  console.log(`   1.000 reservas con 30 conexiones: ${ms.toFixed(0)} ms (${(1000 / (ms / 1000)).toFixed(0)} por segundo)`);
});
