# Backend de producción (Fase 1)

TypeScript + Fastify + PostgreSQL 16. Misma lógica de negocio y misma API que el MVP (`app/`), pero con base de datos real,
varios condominios en una sola base, colas y proveedores de IA intercambiables. El simulador y el panel de `public/` funcionan sin cambios.

## Probarlo
```bash
cd backend
docker compose up -d            # contenedor "backend-condominios": PostgreSQL en el puerto 5433 (solo desarrollo)
cp .env.example .env            # pon tu GEMINI_API_KEY (o LLM_PROVIDERS=simulado para probar sin IA)
npm install
npm run db:migrar               # crea las tablas
npm run db:importar-demo        # carga el "Condominio Demo" con datos de ejemplo
npm start                       # http://localhost:3000  (simulador)  ·  /panel.html
npm test                        # 56 pruebas contra PostgreSQL real
npm run carga                   # prueba de carga con IA simulada
npm run respaldo                # copia de seguridad + prueba de restauración
```
Requiere Node 22.18 o más nuevo (ejecuta TypeScript directamente, sin compilar).

## Cómo se procesa un mensaje
```
WhatsApp / simulador ──► mensajes (entrante, "pendiente") ──► workers de entrada ──► identificar ─► límite por residente
                                                                                       ─► comandos rápidos ─► agente IA (herramientas = dominio SQL)
                                                                                                 │
                         notificaciones (bandeja de salida) ◄── misma transacción que "marcar hecho" ◄┘
                                     │
                         workers de salida ──► canal (simulador hoy · WhatsApp Cloud API en fase 2)
```
- **Orden por teléfono**: un mensaje no se toma si hay uno anterior de la misma persona sin terminar. Entre personas distintas todo corre en paralelo.
- **Sin pérdidas ni duplicados**: la cola vive en Postgres (`FOR UPDATE SKIP LOCKED`). La respuesta y el "hecho" se guardan en una sola transacción;
  si el servidor se cae, el mensaje vuelve a la cola (máx. 3 intentos, luego `fallido` y se le avisa a la persona). Meta reenvía webhooks: `wa_message_id` único los descarta.
- **Salida con reintentos**: espera creciente, 5 intentos y queda `fallida` (visible en `/api/metricas`). Un mensaje fallido ya no bloquea a la persona.
- **Límite por residente**: `politicas.max_mensajes_hora` (60 por defecto) para residentes y externos; al pasarse, se avisa una vez y se descarta el resto sin gastar IA.
- **IA** (`src/ia/llm.ts`): cadena `LLM_PROVIDERS`, reintentos con espera ante 429/503, tope de llamadas simultáneas (`IA_CONCURRENCIA`) y registro de cada llamada
  (tokens, costo, latencia, error) en `uso_ia` por condominio. Un proveedor nuevo es un archivo `src/ia/proveedores/<nombre>.ts` que exporta `generar()`.
  Si un proveedor responde "sin saldo" o "clave inválida", se salta unos minutos (`IA_PAUSA_S`) en vez de fallar en cada mensaje.

## Activar Claude (Anthropic)
1. Cuenta en la consola de Anthropic, crédito prepagado y una clave de API (la creas tú; no la pegues en ningún chat).
2. En `backend/.env`: `ANTHROPIC_API_KEY=...` y `LLM_PROVIDERS=anthropic,gemini` (Claude principal, Gemini de respaldo). Reinicia con `npm start`.
3. Modelo por defecto `claude-haiku-5-5`; `ANTHROPIC_EFFORT` (`medium` por defecto) regula cuánto razona. Cada llamada queda en `uso_ia` con tokens, caché y costo (`/api/metricas` resume la última hora).
Las pruebas (`test/anthropic.test.ts`) usan un servidor falso con el formato real de la API: **no se probó contra la API real** hasta que pongas una clave.
- **Varios condominios**: `condominio_id` en todas las tablas + RLS. El servidor fija el condominio por transacción (`enCondominio`), compatible con PgBouncer.

## Carpetas
- `db/` esquema, migraciones (`001`, `002`), importador del demo y pruebas del esquema. `db/README.md` tiene el diagrama.
- `src/dominio/` reglas de negocio (reservas, visitas, paquetes, técnicos, reclamos, expensas, pedidos, derivaciones, comunicados) como consultas SQL.
- `src/ia/` prompt, herramientas del agente, comandos rápidos, agente, router y proveedores.
- `src/mensajeria/` colas de entrada y salida, estado de conversación y canales de envío.
- `src/api.ts`, `src/servidor.ts` API compatible con el MVP, salud (`/api/health`) y métricas (`/api/metricas`).
- `test/` pruebas del dominio y del recorrido completo, y la prueba de carga.
- `scripts/respaldo.sh` copia de seguridad.

## Pendiente (próximas fases)
Webhook y envío por WhatsApp Cloud API · panel multi-condominio con login · cobro/planes. Ver `docs/produccion-fase1.md`.
