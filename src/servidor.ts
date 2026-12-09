// Arranque: API + archivos del simulador/panel + workers de las colas, en un solo proceso.
// (Para crecer, los workers pueden correr en procesos aparte: comparten solo la base de datos.)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { obtenerPool } from './bd.ts';
import { rutasApi } from './api.ts';
import { activarAcceso } from './acceso.ts';
import { rutasWebhook } from './webhook.ts';
import { iniciarWorkerEntrada } from './mensajeria/entrada.ts';
import { iniciarWorkerSalida } from './mensajeria/salida.ts';

export async function crearServidor() {
  const app = Fastify({ logger: process.env.LOG_HTTP === '1', bodyLimit: 256 * 1024, trustProxy: true });
  activarAcceso(app);
  await app.register(fastifyStatic, { root: path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public') });
  await rutasApi(app);
  await rutasWebhook(app);
  return app;
}

async function main() {
  const puerto = Number(process.env.PORT) || 3000;
  const pool = obtenerPool();
  const app = await crearServidor();
  const entrada = iniciarWorkerEntrada({ pool });
  const salida = iniciarWorkerSalida({ pool });
  await app.listen({ port: puerto, host: process.env.HOST || '0.0.0.0' });
  console.log(`Bot de condominios en http://localhost:${puerto}  (simulador: /  ·  panel: /panel.html)`);
  console.log(`Acceso con clave: ${process.env.PANEL_PASSWORD ? 'sí' : 'NO (abierto; define PANEL_PASSWORD antes de publicar)'}`);
  console.log(`IA: ${process.env.LLM_PROVIDERS || process.env.LLM_PROVIDER || 'gemini'}`);

  // Apagado ordenado: dejar de recibir, terminar lo que está en curso, cerrar la base.
  let cerrando = false;
  const cerrar = async (senal: string) => {
    if (cerrando) return;
    cerrando = true;
    console.log(`${senal}: cerrando…`);
    await app.close();
    await Promise.race([Promise.all([entrada.detener(), salida.detener()]), new Promise((r) => setTimeout(r, 20_000))]);
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => cerrar('SIGTERM'));
  process.on('SIGINT', () => cerrar('SIGINT'));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
