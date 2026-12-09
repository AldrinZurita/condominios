-- =====================================================================
-- Bot de condominios · Esquema PostgreSQL 16 (fase 1)
-- Multi-condominio (multi-tenant) con aislamiento por Row Level Security.
--
-- Decisiones de diseño (ver backend/db/README.md):
--  1. UNA base para todos los condominios. Toda tabla de negocio lleva
--     condominio_id y una política RLS: la app fija `app.condominio_id` al
--     abrir cada transacción y solo ve las filas de ese condominio.
--  2. Las referencias entre tablas son COMPUESTAS (condominio_id, id): la base
--     impide que una reserva del condominio A apunte a una unidad del B.
--  3. Concurrencia resuelta en la base, no en el código: un EXCLUDE evita dos
--     reservas solapadas aunque lleguen en el mismo milisegundo; los códigos
--     legibles (R-1, V-2) salen de un contador atómico; los mensajes de
--     WhatsApp se deduplican por wa_message_id (Meta reintenta webhooks).
--  4. Dinero en centavos (bigint). Teléfonos en formato E.164. Fechas y horas
--     de negocio en hora local del condominio (date/time/timestamp sin zona);
--     los instantes reales (creado_en, etc.) en timestamptz.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS btree_gist;  -- EXCLUDE con igualdad + solape
CREATE EXTENSION IF NOT EXISTS pg_trgm;     -- búsqueda aproximada ("salon", "casa 12")

-- ---------------------------------------------------------------------
-- Roles. condo_app es el que usa el servidor: NO es dueño de las tablas y
-- NO puede saltarse RLS. El dueño (quien corre las migraciones) sí.
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'condo_app') THEN
    CREATE ROLE condo_app NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

-- Condominio activo de la transacción (NULL si no se fijó → no se ve nada).
CREATE OR REPLACE FUNCTION app_condominio() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.condominio_id', true), '')::uuid
$$;

-- ---------------------------------------------------------------------
-- Condominios y su configuración
-- ---------------------------------------------------------------------
CREATE TABLE condominios (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]+$'),
  nombre              text NOT NULL,
  ciudad              text NOT NULL,
  tipo                text NOT NULL CHECK (tipo IN ('barrio_cerrado', 'edificio')),
  zona_horaria        text NOT NULL DEFAULT 'America/La_Paz',
  horario_admin       text,                                  -- "Lun-Vie 08:30-18:30"
  politicas           jsonb NOT NULL DEFAULT '{}'::jsonb,    -- bloqueo_por_mora, delivery_sube, dias_aviso_paquete...
  expensas_config     jsonb NOT NULL DEFAULT '{}'::jsonb,    -- monto_mensual, como_pagar...
  emergencias         jsonb NOT NULL DEFAULT '{}'::jsonb,    -- policia, bomberos, ambulancia
  servicios_externos  jsonb NOT NULL DEFAULT '{}'::jsonb,    -- franjas para técnicos/proveedores
  reglamento_texto    text,
  estado              text NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo', 'pausado', 'baja')),
  creado_en           timestamptz NOT NULL DEFAULT now()
);

-- Número de WhatsApp Business de cada condominio. Meta entrega cada mensaje con
-- el `phone_number_id` al que se escribió: así se sabe de qué condominio es.
CREATE TABLE whatsapp_numeros (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id    uuid NOT NULL REFERENCES condominios (id) ON DELETE CASCADE,
  phone_number_id  text NOT NULL UNIQUE,
  waba_id          text,
  numero           text NOT NULL CHECK (numero ~ '^\+[1-9][0-9]{7,14}$'),
  estado           text NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo', 'pausado')),
  creado_en        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON whatsapp_numeros (condominio_id);

-- Tema → rol que lo atiende (la tabla `ruteo` de la configuración del MVP).
CREATE TABLE ruteo (
  condominio_id  uuid NOT NULL REFERENCES condominios (id) ON DELETE CASCADE,
  tema           text NOT NULL,   -- visitas, paquetes, reclamos, conflictos...
  rol_destino    text NOT NULL CHECK (rol_destino IN ('caseta', 'admin', 'directiva', 'mantenimiento')),
  PRIMARY KEY (condominio_id, tema)
);

CREATE TABLE faq (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  condominio_id  uuid NOT NULL REFERENCES condominios (id) ON DELETE CASCADE,
  pregunta       text NOT NULL,
  respuesta      text NOT NULL,
  orden          int NOT NULL DEFAULT 0
);
CREATE INDEX ON faq (condominio_id, orden);

-- ---------------------------------------------------------------------
-- Personas, unidades, personal
-- ---------------------------------------------------------------------
CREATE TABLE personas (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id  uuid NOT NULL REFERENCES condominios (id) ON DELETE CASCADE,
  nombre         text NOT NULL,
  telefono       text NOT NULL CHECK (telefono ~ '^\+[1-9][0-9]{7,14}$'),
  creado_en      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (condominio_id, id),
  UNIQUE (condominio_id, telefono)       -- un teléfono = una persona por condominio
);

CREATE TABLE unidades (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id  uuid NOT NULL REFERENCES condominios (id) ON DELETE CASCADE,
  codigo         text NOT NULL,          -- "Mz 1 - Casa 3", "Torre A - 402"
  grupo          text GENERATED ALWAYS AS (nullif(split_part(codigo, ' - ', 1), codigo)) STORED, -- "Mz 1" / "Torre A"
  creado_en      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (condominio_id, id),
  UNIQUE (condominio_id, codigo)
);
CREATE INDEX unidades_codigo_trgm ON unidades USING gin (codigo gin_trgm_ops);

CREATE TABLE residencias (
  condominio_id  uuid NOT NULL,
  persona_id     uuid NOT NULL,
  unidad_id      uuid NOT NULL,
  rol            text NOT NULL DEFAULT 'propietario' CHECK (rol IN ('propietario', 'inquilino', 'familiar', 'autorizado', 'otro')),
  PRIMARY KEY (persona_id, unidad_id),
  FOREIGN KEY (condominio_id, persona_id) REFERENCES personas (condominio_id, id) ON DELETE CASCADE,
  FOREIGN KEY (condominio_id, unidad_id)  REFERENCES unidades (condominio_id, id) ON DELETE CASCADE
);
CREATE INDEX ON residencias (condominio_id, unidad_id);

-- Quién atiende cada rol del condominio (caseta, administración, directiva).
CREATE TABLE personal (
  condominio_id  uuid NOT NULL,
  persona_id     uuid NOT NULL,
  rol            text NOT NULL CHECK (rol IN ('caseta', 'admin', 'directiva', 'mantenimiento')),
  cargo          text,
  horario        text,                   -- "24h", "Lun-Vie 08:30-18:30"
  PRIMARY KEY (condominio_id, persona_id, rol),
  FOREIGN KEY (condominio_id, persona_id) REFERENCES personas (condominio_id, id) ON DELETE CASCADE
);

-- Cargos mensuales de expensas. La mora se calcula (vista unidades_mora).
CREATE TABLE expensas_cargos (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id    uuid NOT NULL,
  unidad_id        uuid NOT NULL,
  periodo          date NOT NULL CHECK (periodo = date_trunc('month', periodo)::date),
  monto_centavos   bigint NOT NULL CHECK (monto_centavos >= 0),
  pagado_en        timestamptz,
  comprobante_url  text,
  UNIQUE (unidad_id, periodo),
  FOREIGN KEY (condominio_id, unidad_id) REFERENCES unidades (condominio_id, id) ON DELETE CASCADE
);
CREATE INDEX ON expensas_cargos (condominio_id, periodo) WHERE pagado_en IS NULL;

-- ---------------------------------------------------------------------
-- Áreas comunes y reservas
-- ---------------------------------------------------------------------
CREATE TABLE areas (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id              uuid NOT NULL REFERENCES condominios (id) ON DELETE CASCADE,
  nombre                     text NOT NULL,
  reservable                 boolean NOT NULL DEFAULT false,
  modo                       text CHECK (modo IN ('bloques', 'turnos')),
  horario                    text,                      -- "Mar-Dom 09:00-20:00"
  duracion_turno_min         int CHECK (duracion_turno_min > 0),
  max_invitados              int CHECK (max_invitados >= 0),
  costo_centavos             bigint NOT NULL DEFAULT 0 CHECK (costo_centavos >= 0),
  garantia_centavos          bigint NOT NULL DEFAULT 0 CHECK (garantia_centavos >= 0),
  aprobacion                 text NOT NULL DEFAULT 'automatica' CHECK (aprobacion IN ('automatica', 'admin')),
  anticipacion_min_horas     int NOT NULL DEFAULT 0,
  max_reservas_unidad_mes    int,
  reglas                     text,
  UNIQUE (condominio_id, id),
  UNIQUE (condominio_id, nombre),
  CHECK (NOT reservable OR modo IS NOT NULL)
);
CREATE INDEX areas_nombre_trgm ON areas USING gin (nombre gin_trgm_ops);

-- Bloques fijos (modo 'bloques'). Si fin <= inicio el bloque termina el día siguiente.
CREATE TABLE area_bloques (
  condominio_id  uuid NOT NULL,
  area_id        uuid NOT NULL,
  inicio         time NOT NULL,
  fin            time NOT NULL,
  PRIMARY KEY (area_id, inicio),
  FOREIGN KEY (condominio_id, area_id) REFERENCES areas (condominio_id, id) ON DELETE CASCADE
);

-- Contador atómico de códigos legibles por condominio y prefijo (R, V, P, T, TK, PG, D, C).
CREATE TABLE contadores (
  condominio_id  uuid NOT NULL REFERENCES condominios (id) ON DELETE CASCADE,
  prefijo        text NOT NULL,
  valor          bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (condominio_id, prefijo)
);

-- Devuelve 'R-1', 'R-2'... Atómico: dos llamadas simultáneas nunca repiten número.
CREATE OR REPLACE FUNCTION siguiente_codigo(p_prefijo text) RETURNS text
LANGUAGE sql VOLATILE AS $$
  INSERT INTO contadores (condominio_id, prefijo, valor)
  VALUES (app_condominio(), p_prefijo, 1)
  ON CONFLICT (condominio_id, prefijo) DO UPDATE SET valor = contadores.valor + 1
  RETURNING p_prefijo || '-' || valor
$$;

CREATE TABLE reservas (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id         uuid NOT NULL,
  codigo                text NOT NULL,                  -- R-12
  unidad_id             uuid NOT NULL,
  persona_id            uuid,                           -- titular a cuyo nombre queda
  creada_por_persona_id uuid,                           -- caseta/admin si reservó en nombre del residente
  area_id               uuid NOT NULL,
  fecha                 date NOT NULL,
  inicio                time NOT NULL,
  fin                   time NOT NULL,
  invitados             int NOT NULL DEFAULT 0 CHECK (invitados >= 0),
  estado                text NOT NULL CHECK (estado IN ('pendiente', 'confirmada', 'rechazada', 'cancelada')),
  costo_centavos        bigint NOT NULL DEFAULT 0,
  garantia_centavos     bigint NOT NULL DEFAULT 0,
  -- Rango real en hora local; si fin <= inicio termina al día siguiente (ej. 19:00–02:00).
  inicia_en             timestamp GENERATED ALWAYS AS (fecha + inicio) STORED,
  termina_en            timestamp GENERATED ALWAYS AS (
                          fecha + fin + CASE WHEN fin <= inicio THEN interval '1 day' ELSE interval '0' END
                        ) STORED,
  creado_en             timestamptz NOT NULL DEFAULT now(),
  actualizado_en        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (condominio_id, codigo),
  FOREIGN KEY (condominio_id, unidad_id) REFERENCES unidades (condominio_id, id),
  FOREIGN KEY (condominio_id, persona_id) REFERENCES personas (condominio_id, id),
  FOREIGN KEY (condominio_id, creada_por_persona_id) REFERENCES personas (condominio_id, id),
  FOREIGN KEY (condominio_id, area_id) REFERENCES areas (condominio_id, id),
  -- LA garantía anti-choques: dos reservas vivas del mismo área no pueden solaparse.
  -- La segunda que llegue falla con SQLSTATE 23P01 aunque ambas se envíen a la vez.
  CONSTRAINT reservas_sin_solape EXCLUDE USING gist (
    area_id WITH =,
    tsrange(inicia_en, termina_en, '[)') WITH &&
  ) WHERE (estado IN ('pendiente', 'confirmada'))
);
CREATE INDEX ON reservas (condominio_id, fecha) WHERE estado IN ('pendiente', 'confirmada');
CREATE INDEX ON reservas (condominio_id, unidad_id, fecha DESC);

-- ---------------------------------------------------------------------
-- Operación diaria: visitas, paquetes, técnicos, pedidos
-- ---------------------------------------------------------------------
CREATE TABLE visitas (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id  uuid NOT NULL,
  codigo         text NOT NULL,
  unidad_id      uuid NOT NULL,
  persona_id     uuid,
  nombre_visita  text NOT NULL,
  ci             text,
  placa          text,
  fecha          date NOT NULL,
  hora_aprox     time,
  tipo           text NOT NULL CHECK (tipo IN ('unica', 'recurrente', 'no_anunciada')),
  recurrente     jsonb,                                  -- {"dias":"Lun-Vie","hasta":"2027-02-04"}
  motivo         text,
  estado         text NOT NULL CHECK (estado IN ('esperada', 'esperando_autorizacion', 'ingreso', 'no_llego', 'rechazada')),
  creado_en      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (condominio_id, codigo),
  FOREIGN KEY (condominio_id, unidad_id) REFERENCES unidades (condominio_id, id),
  FOREIGN KEY (condominio_id, persona_id) REFERENCES personas (condominio_id, id)
);
CREATE INDEX ON visitas (condominio_id, fecha DESC);
CREATE INDEX ON visitas (condominio_id, unidad_id, fecha DESC);

-- Una sola autorización pendiente por unidad (la caseta pregunta al residente).
CREATE TABLE autorizaciones_pendientes (
  condominio_id     uuid NOT NULL,
  unidad_id         uuid NOT NULL,
  visita_id         uuid NOT NULL REFERENCES visitas (id) ON DELETE CASCADE,
  telefono_externo  text,
  creado_en         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (unidad_id),
  FOREIGN KEY (condominio_id, unidad_id) REFERENCES unidades (condominio_id, id) ON DELETE CASCADE
);

CREATE TABLE paquetes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id  uuid NOT NULL,
  codigo         text NOT NULL,
  unidad_id      uuid NOT NULL,
  persona_id     uuid,
  tipo           text NOT NULL CHECK (tipo IN ('paquete', 'delivery')),
  descripcion    text NOT NULL,
  estado         text NOT NULL CHECK (estado IN ('anunciado', 'en_caseta', 'entregado')),
  quien_recibe   text,
  llegada_en     timestamptz,
  entregado_en   timestamptz,
  creado_en      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (condominio_id, codigo),
  FOREIGN KEY (condominio_id, unidad_id) REFERENCES unidades (condominio_id, id),
  FOREIGN KEY (condominio_id, persona_id) REFERENCES personas (condominio_id, id)
);
CREATE INDEX ON paquetes (condominio_id, estado, creado_en DESC);

CREATE TABLE tecnicos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id  uuid NOT NULL,
  codigo         text NOT NULL,
  unidad_id      uuid,                                  -- NULL = alcance a todo el condominio
  persona_id     uuid,
  servicio       text NOT NULL,
  motivo         text,
  fecha          date NOT NULL,
  desde          time,
  hasta          time,
  origen         text NOT NULL DEFAULT 'residente' CHECK (origen IN ('residente', 'externo')),
  telefono_externo text,
  estado         text NOT NULL CHECK (estado IN ('esperado', 'ingreso', 'salio', 'no_llego', 'cancelado')),
  creado_en      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (condominio_id, codigo),
  FOREIGN KEY (condominio_id, unidad_id) REFERENCES unidades (condominio_id, id),
  FOREIGN KEY (condominio_id, persona_id) REFERENCES personas (condominio_id, id)
);
CREATE INDEX ON tecnicos (condominio_id, fecha DESC);

CREATE TABLE pedidos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id  uuid NOT NULL,
  codigo         text NOT NULL,
  unidad_id      uuid NOT NULL,
  persona_id     uuid,
  texto          text NOT NULL,
  estado         text NOT NULL CHECK (estado IN ('pendiente', 'en_proceso', 'listo', 'cancelado')),
  creado_en      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (condominio_id, codigo),
  FOREIGN KEY (condominio_id, unidad_id) REFERENCES unidades (condominio_id, id),
  FOREIGN KEY (condominio_id, persona_id) REFERENCES personas (condominio_id, id)
);
CREATE INDEX ON pedidos (condominio_id, estado, creado_en DESC);

-- ---------------------------------------------------------------------
-- Reclamos, derivaciones, comunicados
-- ---------------------------------------------------------------------
CREATE TABLE tickets (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id  uuid NOT NULL,
  codigo         text NOT NULL,
  unidad_id      uuid NOT NULL,
  persona_id     uuid,
  categoria      text NOT NULL CHECK (categoria IN ('reclamo', 'mantenimiento', 'ruido', 'seguridad', 'otro')),
  descripcion    text NOT NULL,
  foto_url       text,
  estado         text NOT NULL DEFAULT 'abierto' CHECK (estado IN ('abierto', 'en_proceso', 'resuelto')),
  asignado_a     text CHECK (asignado_a IN ('caseta', 'admin', 'directiva', 'mantenimiento')),
  creado_en      timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (condominio_id, codigo),
  FOREIGN KEY (condominio_id, unidad_id) REFERENCES unidades (condominio_id, id),
  FOREIGN KEY (condominio_id, persona_id) REFERENCES personas (condominio_id, id)
);
CREATE INDEX ON tickets (condominio_id, estado, creado_en DESC);

CREATE TABLE derivaciones (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id         uuid NOT NULL,
  codigo                text NOT NULL,
  unidad_id             uuid,
  persona_id            uuid,
  rol_origen            text NOT NULL DEFAULT 'residente',
  tema                  text NOT NULL,
  rol_destino           text NOT NULL CHECK (rol_destino IN ('caseta', 'admin', 'directiva', 'mantenimiento')),
  motivo                text,
  resumen_conversacion  text,
  urgente               boolean NOT NULL DEFAULT false,
  fuera_de_horario      boolean NOT NULL DEFAULT false,
  estado                text NOT NULL CHECK (estado IN ('abierta', 'en_cola', 'respondida', 'cerrada')),
  respuesta             text,
  respondida_en         timestamptz,
  creado_en             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (condominio_id, codigo),
  FOREIGN KEY (condominio_id, unidad_id) REFERENCES unidades (condominio_id, id),
  FOREIGN KEY (condominio_id, persona_id) REFERENCES personas (condominio_id, id)
);
CREATE INDEX ON derivaciones (condominio_id, estado, creado_en DESC);

CREATE TABLE comunicados (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id  uuid NOT NULL REFERENCES condominios (id) ON DELETE CASCADE,
  codigo         text NOT NULL,
  texto          text NOT NULL,
  filtro         text,                                  -- "Mz 1", "Torre A" o NULL = todos
  destinatarios  int NOT NULL DEFAULT 0,
  creado_en      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (condominio_id, codigo)
);

-- ---------------------------------------------------------------------
-- Mensajería: registro de conversaciones y bandeja de salida (outbox)
-- ---------------------------------------------------------------------
CREATE TABLE mensajes (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  condominio_id  uuid NOT NULL REFERENCES condominios (id) ON DELETE CASCADE,
  telefono       text NOT NULL,                         -- del residente/personal/externo
  direccion      text NOT NULL CHECK (direccion IN ('entrante', 'saliente')),
  rol            text,                                  -- rol con el que se identificó al remitente
  texto          text,
  tipo           text NOT NULL DEFAULT 'texto',         -- texto, imagen, audio, plantilla...
  wa_message_id  text,                                  -- id de Meta: deduplica reintentos del webhook
  creado_en      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX mensajes_wa_unico ON mensajes (wa_message_id) WHERE wa_message_id IS NOT NULL;
-- Historial reciente de un chat y ventana de 24 h de WhatsApp.
CREATE INDEX mensajes_chat ON mensajes (condominio_id, telefono, creado_en DESC);

-- Notificaciones por enviar (patrón outbox): se insertan en la MISMA transacción
-- que el cambio de negocio, y un worker las toma con FOR UPDATE SKIP LOCKED.
-- Así nunca se pierde ni se duplica un aviso si el servidor se cae a medias.
CREATE TABLE notificaciones (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  condominio_id     uuid NOT NULL REFERENCES condominios (id) ON DELETE CASCADE,
  telefono          text NOT NULL,
  texto             text,
  plantilla         text,                               -- plantilla aprobada por Meta (fuera de ventana 24 h)
  parametros        jsonb,
  estado            text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'enviando', 'enviada', 'fallida')),
  intentos          int NOT NULL DEFAULT 0,
  proximo_intento   timestamptz NOT NULL DEFAULT now(),
  wa_message_id     text,
  error             text,
  creado_en         timestamptz NOT NULL DEFAULT now(),
  enviada_en        timestamptz
);
CREATE INDEX notificaciones_cola ON notificaciones (proximo_intento) WHERE estado IN ('pendiente', 'enviando');

-- Medición del gasto de IA por condominio (para saber cuánto cuesta cada cliente).
CREATE TABLE uso_ia (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  condominio_id     uuid NOT NULL REFERENCES condominios (id) ON DELETE CASCADE,
  mensaje_id        bigint REFERENCES mensajes (id) ON DELETE SET NULL,
  proveedor         text NOT NULL,                      -- anthropic, gemini
  modelo            text NOT NULL,
  tokens_entrada    int NOT NULL DEFAULT 0,
  tokens_salida     int NOT NULL DEFAULT 0,
  tokens_cache      int NOT NULL DEFAULT 0,
  costo_microusd    bigint NOT NULL DEFAULT 0,
  latencia_ms       int,
  ok                boolean NOT NULL DEFAULT true,
  error             text,
  creado_en         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON uso_ia (condominio_id, creado_en DESC);

-- ---------------------------------------------------------------------
-- Usuarios del panel web (fase 3). condominio_id NULL = equipo del sistema.
-- ---------------------------------------------------------------------
CREATE TABLE usuarios_panel (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  condominio_id  uuid REFERENCES condominios (id) ON DELETE CASCADE,
  email          text NOT NULL,
  password_hash  text NOT NULL,
  rol            text NOT NULL CHECK (rol IN ('sistema', 'admin', 'directiva', 'caseta')),
  activo         boolean NOT NULL DEFAULT true,
  creado_en      timestamptz NOT NULL DEFAULT now(),
  CHECK ((rol = 'sistema') = (condominio_id IS NULL))
);
CREATE UNIQUE INDEX ON usuarios_panel (lower(email));

-- ---------------------------------------------------------------------
-- Vista: mora por unidad (equivale a expensas.estado/saldo/meses del MVP)
-- ---------------------------------------------------------------------
CREATE VIEW unidades_mora WITH (security_invoker = true) AS
SELECT u.condominio_id,
       u.id AS unidad_id,
       u.codigo,
       count(c.id) FILTER (WHERE c.pagado_en IS NULL AND c.periodo <= date_trunc('month', now())::date) AS meses,
       coalesce(sum(c.monto_centavos) FILTER (WHERE c.pagado_en IS NULL AND c.periodo <= date_trunc('month', now())::date), 0) AS saldo_centavos
FROM unidades u
LEFT JOIN expensas_cargos c ON c.unidad_id = u.id
GROUP BY u.condominio_id, u.id, u.codigo;

-- ---------------------------------------------------------------------
-- Borrar un condominio borra todo lo suyo: las tablas con claves compuestas
-- también apuntan a condominios para que el ON DELETE CASCADE las alcance.
-- ---------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'residencias', 'personal', 'expensas_cargos', 'area_bloques', 'reservas', 'visitas',
    'autorizaciones_pendientes', 'paquetes', 'tecnicos', 'pedidos', 'tickets', 'derivaciones'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ADD FOREIGN KEY (condominio_id) REFERENCES condominios (id) ON DELETE CASCADE', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- Resolver el condominio de un mensaje entrante (única puerta a whatsapp_numeros)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION resolver_condominio(p_phone_number_id text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT w.condominio_id
  FROM whatsapp_numeros w JOIN condominios c ON c.id = w.condominio_id
  WHERE w.phone_number_id = p_phone_number_id AND w.estado = 'activo' AND c.estado = 'activo'
$$;

-- ---------------------------------------------------------------------
-- Row Level Security: cada tabla solo muestra y acepta filas del condominio activo.
-- ---------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ruteo', 'faq', 'personas', 'unidades', 'residencias', 'personal', 'expensas_cargos',
    'areas', 'area_bloques', 'contadores', 'reservas', 'visitas', 'autorizaciones_pendientes',
    'paquetes', 'tecnicos', 'pedidos', 'tickets', 'derivaciones', 'comunicados',
    'mensajes', 'notificaciones', 'uso_ia'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY aislamiento ON %I USING (condominio_id = app_condominio()) WITH CHECK (condominio_id = app_condominio())', t);
  END LOOP;
END $$;

-- condominios: cada app solo ve el suyo.
ALTER TABLE condominios ENABLE ROW LEVEL SECURITY;
ALTER TABLE condominios FORCE ROW LEVEL SECURITY;
CREATE POLICY aislamiento ON condominios USING (id = app_condominio()) WITH CHECK (id = app_condominio());

-- usuarios_panel: el login (fase 3) usa una función propia; por ahora cerrado a condo_app.
ALTER TABLE usuarios_panel ENABLE ROW LEVEL SECURITY;
ALTER TABLE usuarios_panel FORCE ROW LEVEL SECURITY;
CREATE POLICY aislamiento ON usuarios_panel USING (condominio_id = app_condominio());

-- ---------------------------------------------------------------------
-- Permisos del rol de la app
-- ---------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO condo_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO condo_app;
REVOKE ALL ON whatsapp_numeros FROM condo_app;       -- solo vía resolver_condominio()
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO condo_app;
GRANT EXECUTE ON FUNCTION resolver_condominio(text), siguiente_codigo(text), app_condominio() TO condo_app;
