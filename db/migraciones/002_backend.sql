-- =====================================================================
-- 002 · Soporte del backend: cola de entrada, estado de conversación,
-- campos extra del MVP y vistas con la forma que consumen el panel y el simulador.
-- =====================================================================

-- ---------- Campos que el MVP guardaba sueltos en cada registro ----------
ALTER TABLE reservas    ADD COLUMN creada_por jsonb, ADD COLUMN extra jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE visitas     ADD COLUMN extra jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE paquetes    ADD COLUMN extra jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE pedidos     ADD COLUMN extra jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE tickets     ADD COLUMN extra jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE derivaciones
  ADD COLUMN extra jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN telefono text,            -- quien escribió (puede ser un externo que no está en personas)
  ADD COLUMN nombre_contacto text;
ALTER TABLE tecnicos
  ADD COLUMN extra jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN empresa text,
  ADD COLUMN contacto text,
  ADD COLUMN telefono_contacto text,
  ADD COLUMN solicitado_por text,
  ADD COLUMN alcance text;           -- 'condominio' o el código de la unidad

ALTER TABLE pedidos DROP CONSTRAINT pedidos_estado_check;
ALTER TABLE pedidos ADD CONSTRAINT pedidos_estado_check CHECK (estado IN ('pendiente', 'en_proceso', 'listo', 'no_posible', 'cancelado'));

-- Datos solo de la demo (en producción quedan vacíos)
ALTER TABLE condominios ADD COLUMN demo jsonb;                         -- {"externos":[...]}
ALTER TABLE unidades    ADD COLUMN demo_chat boolean NOT NULL DEFAULT false;

-- ---------- Cola de entrada: cada mensaje entrante se procesa una vez, en orden por teléfono ----------
ALTER TABLE mensajes
  ADD COLUMN estado_proceso text CHECK (estado_proceso IN ('pendiente', 'procesando', 'hecho', 'fallido')),
  ADD COLUMN intentos       int NOT NULL DEFAULT 0,
  ADD COLUMN error          text,
  ADD COLUMN reclamado_en   timestamptz,
  ADD COLUMN procesado_en   timestamptz;
CREATE INDEX mensajes_pendientes ON mensajes (id) WHERE estado_proceso IN ('pendiente', 'procesando');

-- Estado corto de una conversación (ej. comunicado esperando el "sí" del admin).
-- Vive en la base, no en memoria: cualquier instancia del servidor puede continuar la conversación.
CREATE TABLE estado_conversacion (
  condominio_id  uuid NOT NULL REFERENCES condominios (id) ON DELETE CASCADE,
  telefono       text NOT NULL,
  clave          text NOT NULL,
  valor          jsonb NOT NULL,
  expira_en      timestamptz NOT NULL DEFAULT now() + interval '1 hour',
  PRIMARY KEY (condominio_id, telefono, clave)
);
ALTER TABLE estado_conversacion ENABLE ROW LEVEL SECURITY;
ALTER TABLE estado_conversacion FORCE ROW LEVEL SECURITY;
CREATE POLICY aislamiento ON estado_conversacion USING (condominio_id = app_condominio()) WITH CHECK (condominio_id = app_condominio());
GRANT SELECT, INSERT, UPDATE, DELETE ON estado_conversacion TO condo_app;

-- ---------- Vistas con la forma del MVP (ids legibles, nombres, estados con tilde) ----------
CREATE FUNCTION estado_legible(e text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE e WHEN 'ingreso' THEN 'ingresó' WHEN 'no_llego' THEN 'no_llegó' WHEN 'salio' THEN 'salió' ELSE e END
$$;

CREATE VIEW v_reservas WITH (security_invoker = true) AS
SELECT r.condominio_id, r.codigo AS id, u.codigo AS unidad, p.nombre AS residente, p.telefono, a.nombre AS area,
       r.fecha, to_char(r.inicio, 'HH24:MI') AS inicio, to_char(r.fin, 'HH24:MI') AS fin, r.invitados, r.estado,
       (r.costo_centavos / 100.0)::float8 AS costo, (r.garantia_centavos / 100.0)::float8 AS garantia,
       r.creado_en, r.creada_por, r.extra
FROM reservas r
JOIN unidades u ON u.id = r.unidad_id
JOIN areas a ON a.id = r.area_id
LEFT JOIN personas p ON p.id = r.persona_id;

CREATE VIEW v_visitas WITH (security_invoker = true) AS
SELECT v.condominio_id, v.codigo AS id, u.codigo AS unidad, p.nombre AS residente, p.telefono, v.nombre_visita, v.ci, v.placa,
       v.fecha, to_char(v.hora_aprox, 'HH24:MI') AS hora_aprox, v.tipo, v.recurrente, v.motivo,
       estado_legible(v.estado) AS estado, v.creado_en, v.extra
FROM visitas v
JOIN unidades u ON u.id = v.unidad_id
LEFT JOIN personas p ON p.id = v.persona_id;

CREATE VIEW v_paquetes WITH (security_invoker = true) AS
SELECT k.condominio_id, k.codigo AS id, u.codigo AS unidad, p.nombre AS residente, p.telefono, k.tipo, k.descripcion,
       k.estado, k.quien_recibe, k.llegada_en, k.entregado_en, k.creado_en, k.extra
FROM paquetes k
JOIN unidades u ON u.id = k.unidad_id
LEFT JOIN personas p ON p.id = k.persona_id;

CREATE VIEW v_tecnicos WITH (security_invoker = true) AS
SELECT t.condominio_id, t.codigo AS id, u.codigo AS unidad, p.nombre AS residente, p.telefono, t.servicio, t.empresa, t.contacto,
       t.telefono_contacto, t.solicitado_por, t.motivo, t.fecha, to_char(t.desde, 'HH24:MI') AS desde, to_char(t.hasta, 'HH24:MI') AS hasta,
       CASE WHEN t.desde IS NOT NULL OR t.hasta IS NOT NULL
            THEN coalesce(to_char(t.desde, 'HH24:MI'), '?') || '–' || coalesce(to_char(t.hasta, 'HH24:MI'), '?') END AS franja,
       t.alcance, t.origen, estado_legible(t.estado) AS estado, t.creado_en, t.extra
FROM tecnicos t
LEFT JOIN unidades u ON u.id = t.unidad_id
LEFT JOIN personas p ON p.id = t.persona_id;

CREATE VIEW v_tickets WITH (security_invoker = true) AS
SELECT k.condominio_id, k.codigo AS id, u.codigo AS unidad, p.nombre AS residente, p.telefono, k.categoria, k.descripcion,
       k.foto_url AS foto, k.estado, k.asignado_a, k.creado_en, k.actualizado_en, k.extra
FROM tickets k
JOIN unidades u ON u.id = k.unidad_id
LEFT JOIN personas p ON p.id = k.persona_id;

CREATE VIEW v_pedidos WITH (security_invoker = true) AS
SELECT k.condominio_id, k.codigo AS id, u.codigo AS unidad, p.nombre AS residente, p.telefono, k.texto, k.estado, k.creado_en, k.extra
FROM pedidos k
JOIN unidades u ON u.id = k.unidad_id
LEFT JOIN personas p ON p.id = k.persona_id;

CREATE VIEW v_derivaciones WITH (security_invoker = true) AS
SELECT d.condominio_id, d.codigo AS id, u.codigo AS unidad, coalesce(p.nombre, d.nombre_contacto) AS residente, coalesce(p.telefono, d.telefono) AS telefono, d.rol_origen, d.tema, d.rol_destino,
       d.motivo, d.resumen_conversacion, d.urgente, d.fuera_de_horario, d.estado, d.respuesta, d.respondida_en, d.creado_en, d.extra
FROM derivaciones d
LEFT JOIN unidades u ON u.id = d.unidad_id
LEFT JOIN personas p ON p.id = d.persona_id;

CREATE VIEW v_comunicados WITH (security_invoker = true) AS
SELECT condominio_id, codigo AS id, texto, filtro, destinatarios, creado_en FROM comunicados;

GRANT SELECT ON v_reservas, v_visitas, v_paquetes, v_tecnicos, v_tickets, v_pedidos, v_derivaciones, v_comunicados, unidades_mora TO condo_app;
GRANT EXECUTE ON FUNCTION estado_legible(text) TO condo_app;

-- ---------- Orden por teléfono: el índice que usa la consulta "¿hay un mensaje anterior sin terminar?" ----------
CREATE INDEX mensajes_cola_telefono ON mensajes (condominio_id, telefono, id) WHERE estado_proceso IN ('pendiente', 'procesando');
CREATE INDEX notificaciones_cola_telefono ON notificaciones (condominio_id, telefono, id) WHERE estado IN ('pendiente', 'enviando');

-- ---------- Rol de los workers de colas ----------
-- Los workers toman trabajo de TODOS los condominios (no saben de cuál será el siguiente mensaje),
-- así que no pueden usar la política "un condominio a la vez". condo_worker solo ve las dos tablas de las
-- colas; el trabajo en sí (dominio, IA) se hace después con condo_app y el condominio fijado.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'condo_worker') THEN
    CREATE ROLE condo_worker NOLOGIN NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO condo_worker;
GRANT SELECT, INSERT, UPDATE ON mensajes, notificaciones TO condo_worker;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO condo_worker;
CREATE POLICY cola_worker ON mensajes        TO condo_worker USING (true) WITH CHECK (true);
CREATE POLICY cola_worker ON notificaciones  TO condo_worker USING (true) WITH CHECK (true);
