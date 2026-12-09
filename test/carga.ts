// Prueba de carga: cientos de personas escribiendo a la vez, con la IA simulada (no gasta nada).
// Recorre el camino real completo: cola de entrada → workers → dominio en Postgres (RLS) → cola de salida → canal.
//
//   npm run carga                              (valores por defecto)
//   RESIDENTES=1000 MENSAJES=4 SIMULADO_LATENCIA_MS=1500 IA_CONCURRENCIA=40 npm run carga
//
// Variables: RESIDENTES (personas distintas, 300) · MENSAJES (por persona, 3) · SIMULADO_LATENCIA_MS (por llamada a la IA, 600)
//            IA_CONCURRENCIA (llamadas a la IA a la vez, 20) · WORKERS_ENTRADA (30) · WORKERS_SALIDA (4) · PG_POOL_MAX (30)
import { crearPool } from '../db/conexion.ts';
import { importarDemo } from '../db/importar-demo.ts';
import { usarPool } from '../src/bd.ts';
import { iniciarWorkerEntrada, encolarMensaje } from '../src/mensajeria/entrada.ts';
import { iniciarWorkerSalida } from '../src/mensajeria/salida.ts';

process.env.LLM_PROVIDERS = 'simulado';
process.env.SIMULADO_LATENCIA_MS ??= '600';
process.env.COLA_SONDEO_MS ??= '100';

const N = Number(process.env.RESIDENTES) || 300;
const M = Number(process.env.MENSAJES) || 3;
const pool = crearPool(undefined, Number(process.env.PG_POOL_MAX) || 30);
usarPool(pool);

const cond = await importarDemo(pool, {});
await pool.query('TRUNCATE mensajes, notificaciones, uso_ia CASCADE');
// sin tope por hora: aquí se mide capacidad, no el límite por residente
await pool.query(`UPDATE condominios SET politicas = politicas || '{"max_mensajes_hora": 100000}'`);

const tels = Array.from({ length: N }, (_, i) => `+5917${String(1000000 + i)}`);
const entrada = iniciarWorkerEntrada({ pool });
const salida = iniciarWorkerSalida({ pool });

console.log(`Carga: ${N} personas × ${M} mensajes = ${N * M} mensajes de golpe`);
console.log(`IA simulada ${process.env.SIMULADO_LATENCIA_MS} ms/llamada (2 llamadas por mensaje) · tope IA ${process.env.IA_CONCURRENCIA || 20} a la vez · ${process.env.WORKERS_ENTRADA || 30} workers de entrada\n`);

const t0 = Date.now();
// Todos escriben casi a la vez; cada persona manda sus mensajes seguidos (sin esperar la respuesta).
await Promise.all(tels.map(async (tel) => {
  for (let k = 0; k < M; k++) await encolarMensaje(cond, { telefono: tel, texto: `consulta ${k + 1}` }, pool);
}));
const tEncolado = Date.now() - t0;

let ultimo = '';
for (;;) {
  const { rows: [r] } = await pool.query(
    `SELECT (SELECT count(*) FROM mensajes WHERE estado_proceso IN ('pendiente','procesando'))::int AS entrada,
            (SELECT count(*) FROM notificaciones WHERE estado IN ('pendiente','enviando'))::int AS salida`);
  const linea = `  en cola: ${r.entrada} por procesar · ${r.salida} por enviar`;
  if (linea !== ultimo && Math.random() < 0.15) { console.log(linea); ultimo = linea; }
  if (r.entrada === 0 && r.salida === 0) break;
  if (Date.now() - t0 > 300_000) { console.error('Se pasó de 5 minutos: abortando.'); break; }
  await new Promise((r) => setTimeout(r, 100));
}
const total = (Date.now() - t0) / 1000;

const { rows: [e] } = await pool.query(
  `SELECT count(*)::int AS n,
          count(*) FILTER (WHERE estado_proceso = 'hecho')::int AS hechos,
          count(*) FILTER (WHERE estado_proceso = 'fallido')::int AS fallidos,
          percentile_cont(0.5)  WITHIN GROUP (ORDER BY extract(epoch FROM procesado_en - creado_en)) AS p50,
          percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM procesado_en - creado_en)) AS p95,
          max(extract(epoch FROM procesado_en - creado_en)) AS max
   FROM mensajes WHERE direccion = 'entrante'`);
const { rows: [s] } = await pool.query(`SELECT count(*)::int AS n FROM mensajes WHERE direccion = 'saliente'`);
const { rows: [ia] } = await pool.query(`SELECT count(*)::int AS llamadas, count(*) FILTER (WHERE NOT ok)::int AS errores FROM uso_ia`);
// ¿cada persona recibió tantas respuestas como mensajes mandó?
const { rows: [desorden] } = await pool.query(
  `SELECT count(*)::int AS n FROM (SELECT telefono FROM mensajes WHERE direccion = 'saliente' GROUP BY telefono HAVING count(*) <> $1) x`, [M]);

console.log(`\nResultado`);
console.log(`  mensajes recibidos:     ${e.n}  (hechos ${e.hechos}, fallidos ${e.fallidos})`);
console.log(`  respuestas entregadas:  ${s.n}  ${desorden.n ? `⚠ ${desorden.n} personas con respuestas de más o de menos` : '✓ una por mensaje, para todos'}`);
console.log(`  llamadas a la IA:       ${ia.llamadas}  (errores ${ia.errores})`);
console.log(`  guardar los ${e.n} mensajes en la cola: ${(tEncolado / 1000).toFixed(2)} s`);
console.log(`  todo respondido en:     ${total.toFixed(1)} s  →  ${(e.n / total).toFixed(1)} mensajes/s`);
console.log(`  espera hasta ser atendido (desde que llegó): p50 ${(+e.p50).toFixed(1)} s · p95 ${(+e.p95).toFixed(1)} s · máx ${(+e.max).toFixed(1)} s`);

await entrada.detener();
await salida.detener();
await pool.end();
process.exit(e.fallidos || desorden.n || e.hechos !== e.n ? 1 : 0);
