# Base de datos (PostgreSQL 16)

Una sola base para todos los condominios. Esquema en `migraciones/001_esquema.sql`.

## Cómo correrlo
```
cd backend
docker compose up -d          # Postgres 16 en localhost:5433
npm install
npm run db:migrar             # aplica las migraciones pendientes
npm run db:importar-demo      # carga Condominio Demo (y los registros de demo-mvp/data/db.json si existe)
npm run db:probar             # 11 pruebas contra la base real, incluidas las de concurrencia
```

## Mapa de tablas
```mermaid
erDiagram
  condominios ||--o{ whatsapp_numeros : "número de WhatsApp"
  condominios ||--o{ unidades : tiene
  condominios ||--o{ areas : tiene
  condominios ||--o{ personas : tiene
  personas ||--o{ residencias : vive
  unidades ||--o{ residencias : alberga
  personas ||--o{ personal : "caseta/admin/directiva"
  unidades ||--o{ expensas_cargos : "cargos mensuales"
  areas ||--o{ area_bloques : bloques
  areas ||--o{ reservas : reservada
  unidades ||--o{ reservas : "a nombre de"
  unidades ||--o{ visitas : espera
  unidades ||--o{ paquetes : recibe
  unidades ||--o{ tecnicos : "visita técnica"
  unidades ||--o{ tickets : reclama
  unidades ||--o{ derivaciones : deriva
  condominios ||--o{ comunicados : envía
  condominios ||--o{ mensajes : "chat (log)"
  condominios ||--o{ notificaciones : "cola de salida"
  condominios ||--o{ uso_ia : "gasto de IA"
```

## Qué resuelve la base y no el código
| Problema | Cómo lo resuelve |
|---|---|
| Un condominio no debe ver datos de otro | Row Level Security en todas las tablas. La app abre cada transacción con `app.condominio_id`; sin eso no ve nada. El rol `condo_app` no puede saltarse RLS. |
| Una referencia cruzada entre condominios | Claves foráneas compuestas `(condominio_id, id)`: la base rechaza una reserva de A sobre una unidad de B. |
| Dos residentes reservan lo mismo a la vez | `EXCLUDE USING gist` sobre `(area, rango de tiempo)`: la segunda falla con SQLSTATE `23P01`. Incluye eventos que cruzan la medianoche (19:00–02:00). |
| Códigos legibles R-1, V-2 sin repetirse | Contador atómico por condominio y prefijo: `siguiente_codigo('R')`. |
| Meta reenvía el mismo webhook | `mensajes.wa_message_id` único: se guarda una sola vez. |
| Avisos que se pierden si el servidor se cae | Tabla `notificaciones` (outbox): se inserta en la misma transacción que el cambio y un worker la toma con `FOR UPDATE SKIP LOCKED`. |
| Saber qué condominio escribió | `resolver_condominio(phone_number_id)`, única puerta a `whatsapp_numeros`. |
| Cuánto cuesta cada cliente | `uso_ia`: tokens y costo por llamada y condominio. |

## Diferencias con el MVP (db.json)
- Los ids ahora son uuid; el código legible (`R-12`) es una columna aparte, única por condominio.
- Estados sin tildes: `ingresó` → `ingreso`, `no_llegó` → `no_llego`.
- Dinero en centavos (Bs 350 → 35000). Teléfonos en formato E.164.
- La mora ya no es un dato suelto: se calcula de `expensas_cargos` (vista `unidades_mora`).
- El seed del MVP crea un reclamo con categoría `limpieza`, que el MVP normaliza a `otro`; el importador hace lo mismo.

## Pendiente (siguientes fases)
- `mensajes` sin particionar: conviene particionar por mes cuando pase de ~10 millones de filas.
- Login del panel (`usuarios_panel` ya existe, falta la función de autenticación).
- Un teléfono externo (ELFEC, PedidosYa) no tiene tabla propia: se identifica por no estar en `personas`.
