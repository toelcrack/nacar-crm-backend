-- Esquema del CRM de Nacar Service.
-- Se puede correr muchas veces sin romper nada (todo con IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS usuarios (
  id SERIAL PRIMARY KEY,
  nombre TEXT NOT NULL,
  correo TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  rol TEXT NOT NULL CHECK (rol IN ('admin','mecanico')),
  activo BOOLEAN NOT NULL DEFAULT true,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS vehiculos (
  id SERIAL PRIMARY KEY,
  patente TEXT NOT NULL UNIQUE,
  marca TEXT,
  modelo TEXT,
  anio TEXT,
  combustible TEXT NOT NULL DEFAULT 'bencina' CHECK (combustible IN ('bencina','diesel')),
  motor TEXT,
  vin TEXT,
  cliente_nombre TEXT,
  cliente_correo TEXT,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  creado_por INTEGER REFERENCES usuarios(id)
);

-- "motor" y "vin" se agregaron el 11-sep-2026 (ver "Simulador de mantención" más abajo) a una
-- tabla que ya existía desde el inicio — ALTER TABLE porque CREATE TABLE IF NOT EXISTS no
-- agrega columnas nuevas a una tabla que ya existe en producción.
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS motor TEXT;
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS vin TEXT;

-- Cliente como entidad propia (agregado 14-sep-2026): antes el "cliente" era solo texto suelto
-- (cliente_nombre/cliente_correo) pegado a cada vehículo — eso no permite saber que dos autos
-- son del mismo dueño, ni reasignar un auto a otro dueño cuando se vende sin perder su historial
-- de mantenciones. cliente_nombre/cliente_correo NO se borran (quedan de respaldo para lo ya
-- migrado y por si algún vehículo todavía no tiene cliente_id) — el dato "vivo" pasa a vivir en
-- clientes + vehiculos.cliente_id. Ver src/migrate/migrar_clientes.js para la migración de datos.
CREATE TABLE IF NOT EXISTS clientes (
  id SERIAL PRIMARY KEY,
  nombre TEXT NOT NULL,
  correo TEXT,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_clientes_correo ON clientes (LOWER(correo));
CREATE INDEX IF NOT EXISTS idx_clientes_nombre ON clientes (LOWER(nombre));

ALTER TABLE clientes ADD COLUMN IF NOT EXISTS telefono TEXT;
ALTER TABLE vehiculos ADD COLUMN IF NOT EXISTS cliente_id INTEGER REFERENCES clientes(id);
CREATE INDEX IF NOT EXISTS idx_vehiculos_cliente ON vehiculos (cliente_id);

CREATE TABLE IF NOT EXISTS mantenciones (
  id SERIAL PRIMARY KEY,
  vehiculo_id INTEGER NOT NULL REFERENCES vehiculos(id) ON DELETE CASCADE,
  fecha DATE,
  km INTEGER,
  tecnico TEXT,
  costo INTEGER,
  motor TEXT,
  aceite TEXT,
  litros TEXT,
  filtro_aire BOOLEAN NOT NULL DEFAULT false,
  filtro_aire_codigo TEXT,
  filtro_polen BOOLEAN NOT NULL DEFAULT false,
  filtro_polen_codigo TEXT,
  filtro_aceite BOOLEAN NOT NULL DEFAULT false,
  filtro_aceite_codigo TEXT,
  filtro_combustible BOOLEAN NOT NULL DEFAULT false,
  filtro_combustible_codigo TEXT,
  notas TEXT,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  creado_por INTEGER REFERENCES usuarios(id),
  editado_en TIMESTAMPTZ,
  editado_por INTEGER REFERENCES usuarios(id)
);

CREATE INDEX IF NOT EXISTS idx_vehiculos_patente ON vehiculos (patente);
CREATE INDEX IF NOT EXISTS idx_vehiculos_marca_modelo ON vehiculos (marca, modelo);
CREATE INDEX IF NOT EXISTS idx_mantenciones_vehiculo ON mantenciones (vehiculo_id);

-- Listas configurables para los selectores de "Marca" y "Técnico" (no son llaves foráneas:
-- vehiculos.marca y mantenciones.tecnico siguen siendo texto libre, esto es solo la lista de sugerencias).
CREATE TABLE IF NOT EXISTS marcas (
  id SERIAL PRIMARY KEY,
  nombre TEXT NOT NULL UNIQUE,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tecnicos (
  id SERIAL PRIMARY KEY,
  nombre TEXT NOT NULL UNIQUE,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Agenda del taller: bahías fijas (3 elevadores + 1 patio de espera) para saber, de un vistazo,
-- qué auto está en cada una y qué se le está haciendo. vehiculo_id usa ON DELETE SET NULL (no
-- CASCADE) para que si algún día se elimina el vehículo, la bahía quede libre en vez de romperse.
CREATE TABLE IF NOT EXISTS bahias (
  id SERIAL PRIMARY KEY,
  nombre TEXT NOT NULL UNIQUE,
  tipo TEXT NOT NULL DEFAULT 'elevador' CHECK (tipo IN ('elevador','patio')),
  orden INTEGER NOT NULL DEFAULT 0,
  vehiculo_id INTEGER REFERENCES vehiculos(id) ON DELETE SET NULL,
  nota TEXT,
  ocupado_desde TIMESTAMPTZ
);

-- Calendario de mantenciones futuras por bahía (agregado 09-sep-2026): permite agendar, con
-- fecha y horas, qué auto va a ocupar cada elevador/patio los próximos días, no solo saber
-- quién está ahí ahora. "atrasado" es una bandera visual (borde/alerta) para marcar atrasos o
-- problemas con el auto asignado a esa cita, sin perder la nota original del trabajo.
-- No reemplaza "bahias" (que sigue siendo "quién está ahí ahora mismo" para autos sin cita
-- previa) — es aditivo, así que no afecta nada de lo ya desplegado y probado.
--
-- bahia_id es NULLABLE (cambiado 28-oct-2026): Andy (asesor) agenda la cita con fecha/hora pero
-- SIN elegir elevador — queda "pendiente" hasta que el mecánico la ingresa físicamente a un
-- elevador/patio disponible (ver POST /api/citas/:id/ingresar en src/routes/citas.js). Antes
-- bahia_id era obligatorio desde que se creaba la cita.
CREATE TABLE IF NOT EXISTS citas (
  id SERIAL PRIMARY KEY,
  bahia_id INTEGER REFERENCES bahias(id) ON DELETE CASCADE,
  vehiculo_id INTEGER NOT NULL REFERENCES vehiculos(id) ON DELETE CASCADE,
  fecha DATE NOT NULL,
  hora_inicio TIME NOT NULL,
  hora_fin TIME,
  nota TEXT,
  atrasado BOOLEAN NOT NULL DEFAULT false,
  -- Ingreso físico al elevador/patio (agregado 28-oct-2026, segunda ronda): bahia_id es solo la
  -- SUGERENCIA de Andy al agendar — el ingreso real a una bahía siempre es una acción manual del
  -- mecánico (ver POST /api/citas/:id/ingresar), marcada aquí. TIMESTAMPTZ para que "ahora" sea
  -- el instante real sin depender de en qué zona horaria esté configurado el servidor.
  ingresado_en TIMESTAMPTZ,
  -- Momento real en que el auto salió de la bahía (agregado 28-oct-2026, tercera ronda) —
  -- DISTINTO de hora_fin, que es solo la hora de término AGENDADA por Andy (ej. "10:00-11:00"),
  -- un dato informativo que puede venir seteado desde que se creó la cita, antes de que el auto
  -- siquiera entrara. Usar hora_fin para decidir "ocupada" era el bug: una cita agendada con
  -- hora_fin ya traía ese valor no-NULL aunque el auto recién se estuviera ingresando, por lo que
  -- nunca aparecía como ocupando la bahía. salida_en es TIMESTAMPTZ y solo lo pone
  -- POST /bahias/:id/liberar — "ocupada" pasa a ser ingresado_en IS NOT NULL AND salida_en IS NULL.
  salida_en TIMESTAMPTZ,
  -- El cliente agendó pero nunca llegó — distinto de cancelar por error: el registro queda
  -- (útil a futuro para medir inasistencia), solo deja de contar como "pendiente".
  no_show BOOLEAN NOT NULL DEFAULT false,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  creado_por INTEGER REFERENCES usuarios(id),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_citas_bahia_fecha ON citas (bahia_id, fecha);
CREATE INDEX IF NOT EXISTS idx_citas_fecha ON citas (fecha);

-- Chat de comentarios por cita (agregado 09-sep-2026): reemplaza el casillero único de
-- "atrasado" por una conversación real — cualquiera puede ir dejando mensajes con fecha/hora
-- y autor (ej. "9:40 llegó el auto", "10:15 atraso: falta repuesto", "11:00 resuelto, listo").
-- "atrasado" en cada mensaje es opcional: si se marca, ese mensaje pasa a ser el estado vigente
-- de la cita (citas.atrasado se actualiza solo al postear un comentario nuevo).
CREATE TABLE IF NOT EXISTS cita_comentarios (
  id SERIAL PRIMARY KEY,
  cita_id INTEGER NOT NULL REFERENCES citas(id) ON DELETE CASCADE,
  usuario_id INTEGER REFERENCES usuarios(id),
  autor_nombre TEXT NOT NULL,
  mensaje TEXT NOT NULL,
  atrasado BOOLEAN NOT NULL DEFAULT false,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cita_comentarios_cita ON cita_comentarios (cita_id);

-- Catálogo Mann Filter (agregado 11-sep-2026): referencia de qué filtro (código Mann) usa cada
-- combinación marca/modelo/motor/año, según el catálogo oficial del fabricante. Es tabla de
-- referencia pura (no depende de nuestros vehículos ni mantenciones) que se recarga completa
-- cada vez que se corre el importador (TRUNCATE + INSERT), porque no tiene una llave natural
-- única por fila y el archivo fuente (Excel de Mann) se reemplaza entero cuando cambia.
-- Se usa junto con "nuestra experiencia" (mantenciones) para sugerir filtros en el Simulador:
-- ver src/filtros.js para la lógica de matching de ambas fuentes.
CREATE TABLE IF NOT EXISTS catalogo_mann (
  id SERIAL PRIMARY KEY,
  marca TEXT NOT NULL,
  marca_norm TEXT NOT NULL,
  modelo TEXT NOT NULL,
  motor TEXT,
  anios_texto TEXT,
  anio_desde INTEGER,
  anio_hasta INTEGER,
  anio_wildcard BOOLEAN NOT NULL DEFAULT false,
  es_diesel BOOLEAN NOT NULL DEFAULT false,
  filtro_aire_codigo TEXT,
  filtro_aceite_codigo TEXT,
  filtro_combustible_codigo TEXT,
  filtro_polen_codigo TEXT,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_catalogo_mann_marca_norm ON catalogo_mann (marca_norm);

-- Estado del auto en el taller (agregado 23-oct-2026): lo que el mecánico va completando
-- mientras el vehículo está en la bahía — estado de frenos/discos y el checklist de tareas que
-- pidió el asesor al recibir el auto (con diagnóstico y fotos opcionales para las tareas que lo
-- requieren, ej. Simulador de camino). Vive en "citas" porque es estado de la VISITA actual, no
-- del vehículo en general — cada vez que el auto vuelve con una cita nueva, parte en blanco.
-- "tareas" es JSONB: arreglo de {nombre, estado, visibilidad, diagnostico, fotos:[dataURL,...]}.
-- Las fotos se guardan como data URL (base64) directo en la fila — simple para partir; si el
-- volumen de fotos crece mucho más adelante, se puede migrar a un storage externo (ej. S3) sin
-- perder los datos ya cargados.
ALTER TABLE citas ADD COLUMN IF NOT EXISTS kilometraje TEXT;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS pastillas_del TEXT;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS pastillas_tra TEXT;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS discos_del TEXT;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS discos_tra TEXT;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS pastillas_tra_tipo TEXT NOT NULL DEFAULT 'pastillas';
ALTER TABLE citas ADD COLUMN IF NOT EXISTS pastillas_tra_bloqueada BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS discos_del_rectificar BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS discos_tra_rectificar BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS estado_general TEXT;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS nota_estado TEXT;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS tareas JSONB NOT NULL DEFAULT '[]'::jsonb;

-- bahia_id pasa a ser opcional (28-oct-2026): para una tabla "citas" que YA existe en
-- producción con bahia_id NOT NULL, el ADD COLUMN de arriba no alcanza — hay que soltar
-- explícitamente la restricción NOT NULL. Es seguro correrlo muchas veces (si ya está
-- nullable, no hace nada).
ALTER TABLE citas ALTER COLUMN bahia_id DROP NOT NULL;

-- Ingreso físico al elevador/patio, separado de la hora agendada (28-oct-2026, segunda ronda):
-- se descubrió en producción que "pendiente = bahia_id IS NULL" no sirve, porque Andy a veces
-- sí sugiere un elevador al agendar (o la cita es de antes de este cambio) y el auto de todas
-- formas no ha entrado físicamente todavía — y porque el auto-ocupado por hora (hora_inicio <=
-- ahora) podía marcar "Ocupada" sola antes de que el mecánico confirmara que el auto llegó, o
-- no reflejar que terminó entrando en OTRA bahía porque la sugerida se liberó después. Ahora el
-- ingreso SIEMPRE es una acción manual (columna ingresado_en arriba) y "pendiente" es
-- "ingresado_en IS NULL", sin importar qué bahía sugirió Andy.
ALTER TABLE citas ADD COLUMN IF NOT EXISTS ingresado_en TIMESTAMPTZ;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS no_show BOOLEAN NOT NULL DEFAULT false;

-- Índice de "pendientes": antes filtraba por bahia_id IS NULL. CREATE INDEX IF NOT EXISTS con
-- el mismo nombre NO actualiza la condición de un índice que ya exista con otra — hay que
-- dropearlo primero para que quede con la condición correcta.
DROP INDEX IF EXISTS idx_citas_pendientes;
CREATE INDEX IF NOT EXISTS idx_citas_pendientes ON citas (fecha) WHERE ingresado_en IS NULL AND NOT no_show;

-- salida_en (28-oct-2026, tercera ronda — ver comentario junto a ingresado_en en el CREATE
-- TABLE más arriba): separa "hora de término agendada" (hora_fin, informativa) de "momento real
-- en que la bahía quedó libre" (salida_en, lo único que ahora decide "ocupada"). Bug real
-- encontrado en producción: una cita de Andy con hora_inicio/hora_fin "10:00-11:00" ya traía
-- hora_fin no-NULL desde que se creó — al ingresarla, quedaba con ingresado_en seteado pero
-- "ocupada" seguía evaluando falso porque el chequeo viejo usaba hora_fin IS NULL.
ALTER TABLE citas ADD COLUMN IF NOT EXISTS salida_en TIMESTAMPTZ;

-- Sensor de desgaste y "reemplazar" en pastillas/balatas (29-oct-2026): a pedido del usuario,
-- junto al % de vida útil de las pastillas delanteras y traseras (pastillas o balatas, según el
-- tipo elegido) se registra si el auto tiene sensor de desgaste y si se decide reemplazar la
-- pieza, como un dato aparte del % — no reemplaza el % existente, se agrega. Solo aplica a
-- pastillas/balatas, no a discos/tambor (que ya tienen su propio "Rectificar").
ALTER TABLE citas ADD COLUMN IF NOT EXISTS pastillas_del_sensor BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS pastillas_del_reemplazar BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS pastillas_tra_sensor BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS pastillas_tra_reemplazar BOOLEAN NOT NULL DEFAULT false;

-- WhatsApp de la cita (3-nov-2026): el teléfono vive en el cliente; "confirmada_cliente" lo marca
-- Andy a mano cuando el cliente responde que sí por WhatsApp (el mensaje se envía con un botón
-- que abre wa.me con el texto ya escrito — no hay envío automático).
ALTER TABLE citas ADD COLUMN IF NOT EXISTS confirmada_cliente BOOLEAN NOT NULL DEFAULT false;

-- Respuesta del cliente por enlace (3-nov-2026): cada cita puede tener un enlace único
-- (/c/<token>) que se manda en el mensaje de WhatsApp; el cliente elige Sí/No ahí.
ALTER TABLE citas ADD COLUMN IF NOT EXISTS token_confirmacion TEXT;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS respuesta_cliente TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_citas_token_confirmacion ON citas (token_confirmacion) WHERE token_confirmacion IS NOT NULL;

-- Permisos por sección (3/4-nov-2026): quién puede entrar a "Taller" y quién a "Agenda". Las
-- cuentas que ya existían quedan con acceso a las dos (DEFAULT true). Los administradores
-- siempre tienen acceso a todo, sin importar estos valores.
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS acceso_taller BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS acceso_agenda BOOLEAN NOT NULL DEFAULT true;

-- Administrador supremo (26-nov-2026): el dueño. Es el único que puede cambiar la clave de
-- cualquier cuenta; los demás administradores no pueden desactivarlo ni cambiarle los accesos.
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS es_supremo BOOLEAN NOT NULL DEFAULT false;

-- Agenda solo para mirar (26-nov-2026): la cuenta ve la agenda pero no puede crear, mover ni cancelar citas.
-- Se combina con acceso_agenda: sin acceso = no la ve; con acceso y agenda_solo_ver = solo la mira.
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS agenda_solo_ver BOOLEAN NOT NULL DEFAULT false;

-- Notificaciones push (26-nov-2026) y botón "Terminé" del mecánico.
-- usuarios.avisos: lista de avisos que recibe cada persona (se elige en Equipo). Vacío = ninguno.
-- Claves: agendado, ingresado, listo, entregado, confirmacion.
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS avisos TEXT[] NOT NULL DEFAULT '{}';
-- citas.listo_en: el mecánico marcó "Terminé" (el auto está listo para que Andy lo entregue).
ALTER TABLE citas ADD COLUMN IF NOT EXISTS listo_en TIMESTAMPTZ;
-- Un celular/navegador suscrito a las notificaciones de una cuenta.
CREATE TABLE IF NOT EXISTS push_suscripciones (
  id SERIAL PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_push_usuario ON push_suscripciones (usuario_id);
-- Configuración interna (ej. llaves VAPID que se generan solas la primera vez).
CREATE TABLE IF NOT EXISTS app_config (
  clave TEXT PRIMARY KEY,
  valor TEXT NOT NULL
);

-- Resumen del día (26-nov-2026): quién hizo cada paso de una cita y cuándo respondió el cliente.
-- Se llenan aparte (sin frenar la acción principal), así que si faltaran nunca rompen el taller.
ALTER TABLE citas ADD COLUMN IF NOT EXISTS ingresado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS listo_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS salida_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS respondida_en TIMESTAMPTZ;

-- Medición de discos (mm de espesor) y fotos (26-nov-2026). Las fotos se guardan comprimidas
-- como data URL, igual que las de las tareas. foto_tablero: testigos encendidos al ingresar.
ALTER TABLE citas ADD COLUMN IF NOT EXISTS discos_del_mm TEXT;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS discos_tra_mm TEXT;
-- Espesor mínimo del disco (mm, el que trae grabado el disco) para compararlo con el medido (5-dic-2026).
ALTER TABLE citas ADD COLUMN IF NOT EXISTS discos_del_min TEXT;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS discos_tra_min TEXT;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS discos_del_foto TEXT;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS discos_tra_foto TEXT;
ALTER TABLE citas ADD COLUMN IF NOT EXISTS foto_tablero TEXT;

-- Leads (6-dic-2026): solicitudes de cotización que llegan desde la web (página Cotizador).
-- estado: nuevo -> contactado -> agendado | perdido.
CREATE TABLE IF NOT EXISTS leads (
  id SERIAL PRIMARY KEY,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  nombre TEXT NOT NULL,
  telefono TEXT NOT NULL,
  marca TEXT,
  modelo TEXT,
  anio TEXT,
  kilometraje TEXT,
  patente TEXT,
  mensaje TEXT,
  origen TEXT NOT NULL DEFAULT 'web-cotizador',
  estado TEXT NOT NULL DEFAULT 'nuevo' CHECK (estado IN ('nuevo','contactado','agendado','perdido')),
  nota TEXT,
  vehiculo_id INTEGER REFERENCES vehiculos(id) ON DELETE SET NULL,
  atendido_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  atendido_en TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_leads_estado ON leads (estado, creado_en DESC);
-- Aviso nuevo "lead": se activa una sola vez a los administradores (después cada uno lo apaga/enciende en Equipo).
WITH ins AS (
  INSERT INTO app_config (clave, valor) VALUES ('leads_avisos_admins', '1') ON CONFLICT DO NOTHING RETURNING 1
)
UPDATE usuarios SET avisos = array_append(avisos, 'lead')
WHERE rol = 'admin' AND EXISTS (SELECT 1 FROM ins) AND NOT ('lead' = ANY(avisos));

-- Leads: contacto y vínculo con el CRM (6-dic-2026). Al llegar un lead se crea (o reutiliza) el cliente y el vehículo.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS correo TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS cliente_id INTEGER REFERENCES clientes(id) ON DELETE SET NULL;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS vehiculo_creado BOOLEAN NOT NULL DEFAULT false;
-- Permiso para ver el módulo Leads (contacto con clientes): solo administradores y quien se marque en Equipo.
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS acceso_leads BOOLEAN NOT NULL DEFAULT false;
-- Una sola vez: se le da acceso a Leads a la cuenta de Andy (asesor de servicio).
WITH ins AS (
  INSERT INTO app_config (clave, valor) VALUES ('leads_acceso_andy', '1') ON CONFLICT DO NOTHING RETURNING 1
)
UPDATE usuarios SET acceso_leads = true
WHERE rol <> 'admin' AND nombre ILIKE 'andy%' AND EXISTS (SELECT 1 FROM ins);

-- Leads: motor y combustible del auto (6-dic-2026).
ALTER TABLE leads ADD COLUMN IF NOT EXISTS motor TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS combustible TEXT;
-- Cotizaciones por marca/modelo (6-dic-2026): el administrador las carga en el CRM y la página Cotizador de la web
-- las muestra al instante cuando alguien indica un auto que coincide. anio_desde/anio_hasta/motor/combustible
-- vacíos = "cualquiera". foto: imagen en base64 (data URL), ya reducida desde el CRM.
CREATE TABLE IF NOT EXISTS cotizaciones (
  id SERIAL PRIMARY KEY,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  marca TEXT NOT NULL,
  modelo TEXT NOT NULL,
  anio_desde INTEGER,
  anio_hasta INTEGER,
  motor TEXT,
  combustible TEXT,
  titulo TEXT NOT NULL,
  trabajos TEXT,
  precio INTEGER NOT NULL CHECK (precio >= 0),
  foto TEXT,
  activo BOOLEAN NOT NULL DEFAULT true
);
CREATE INDEX IF NOT EXISTS idx_cotizaciones_marca ON cotizaciones (LOWER(marca));

-- Leads: la cita que se agendó desde el lead (para confirmar la hora desde ahí) (6-dic-2026).
ALTER TABLE leads ADD COLUMN IF NOT EXISTS cita_id INTEGER REFERENCES citas(id) ON DELETE SET NULL;

-- Leads: servicio que pide el cliente en el formulario de la web (9-dic-2026).
ALTER TABLE leads ADD COLUMN IF NOT EXISTS servicios TEXT;

-- Taller con un elevador más (14-dic-2026): Patio + Elevador 1, 2 y 3 + Alineadora.
-- Se agrega "Elevador 3" una sola vez y queda después del Elevador 2 (la Alineadora y el Patio se corren).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM bahias WHERE nombre = 'Elevador 3') THEN
    UPDATE bahias SET orden = orden + 1 WHERE orden >= 3;
    INSERT INTO bahias (nombre, tipo, orden) VALUES ('Elevador 3', 'elevador', 3);
  END IF;
END $$;

-- Pendientes y lista de compras (16-dic-2026). tipo 'pendiente' = cosas por hacer (ej. piezas por
-- cotizar para una patente); tipo 'compra' = lista de compras para cuando salen a comprar.
CREATE TABLE IF NOT EXISTS pendientes (
  id SERIAL PRIMARY KEY,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  tipo TEXT NOT NULL DEFAULT 'pendiente' CHECK (tipo IN ('pendiente','compra')),
  texto TEXT NOT NULL,
  categoria TEXT,
  patente TEXT,
  hecho BOOLEAN NOT NULL DEFAULT false,
  hecho_en TIMESTAMPTZ,
  creado_por TEXT,
  hecho_por TEXT
);
CREATE INDEX IF NOT EXISTS pendientes_tipo_hecho_idx ON pendientes (tipo, hecho, creado_en);

-- Otro elevador más (16-dic-2026): "Elevador 4", después del Elevador 3 (la Alineadora y el Patio se corren).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM bahias WHERE nombre = 'Elevador 4') THEN
    UPDATE bahias SET orden = orden + 1 WHERE orden >= 4;
    INSERT INTO bahias (nombre, tipo, orden) VALUES ('Elevador 4', 'elevador', 4);
  END IF;
END $$;

-- Espacio "En espera" (22-dic-2026): autos que salieron del elevador esperando respuesta del cliente,
-- un diagnóstico o repuestos. Es UNA sola bahía de tipo 'espera' donde caben todos los autos que
-- hagan falta (a diferencia de un elevador, que solo admite uno). citas.en_espera_desde guarda
-- desde cuándo está esperando cada auto (la pone sola el trigger de abajo).
ALTER TABLE citas ADD COLUMN IF NOT EXISTS en_espera_desde timestamptz;
DO $$
DECLARE principal int;
BEGIN
  ALTER TABLE bahias DROP CONSTRAINT IF EXISTS bahias_tipo_check;
  ALTER TABLE bahias ADD CONSTRAINT bahias_tipo_check CHECK (tipo IN ('elevador','patio','espera','entrega'));
  SELECT id INTO principal FROM bahias WHERE tipo = 'espera' ORDER BY orden, id LIMIT 1;
  IF principal IS NULL THEN
    INSERT INTO bahias (nombre, tipo, orden) VALUES ('En espera', 'espera', 20) RETURNING id INTO principal;
  END IF;
  -- Versión anterior (3 lugares): se juntan todos los autos en la única bahía de espera.
  UPDATE citas SET bahia_id = principal WHERE bahia_id IN (SELECT id FROM bahias WHERE tipo = 'espera' AND id <> principal);
  BEGIN
    DELETE FROM bahias WHERE tipo = 'espera' AND id <> principal;
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  UPDATE bahias SET nombre = 'En espera'
   WHERE id = principal AND nombre <> 'En espera' AND NOT EXISTS (SELECT 1 FROM bahias WHERE nombre = 'En espera');
END $$;

CREATE OR REPLACE FUNCTION citas_en_espera_desde() RETURNS trigger AS $fn$
BEGIN
  IF NEW.bahia_id IS NOT NULL AND (SELECT tipo FROM bahias WHERE id = NEW.bahia_id) IN ('espera','entrega') THEN
    IF TG_OP = 'INSERT' OR OLD.bahia_id IS DISTINCT FROM NEW.bahia_id OR NEW.en_espera_desde IS NULL THEN
      NEW.en_espera_desde := now();
    END IF;
  ELSE
    NEW.en_espera_desde := NULL;
  END IF;
  RETURN NEW;
END $fn$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_citas_en_espera_desde ON citas;
CREATE TRIGGER trg_citas_en_espera_desde BEFORE INSERT OR UPDATE OF bahia_id ON citas
  FOR EACH ROW EXECUTE FUNCTION citas_en_espera_desde();
-- Autos que ya estaban en espera antes de existir esta columna: se toma su última actualización.
UPDATE citas SET en_espera_desde = COALESCE(actualizado_en, now())
 WHERE en_espera_desde IS NULL AND ingresado_en IS NOT NULL AND salida_en IS NULL
   AND bahia_id IN (SELECT id FROM bahias WHERE tipo = 'espera');

-- Aviso push 'por_entregar': se activa una sola vez a quienes ya reciben 'listo' (Terminan un auto).
WITH ins AS (
  INSERT INTO app_config (clave, valor) VALUES ('por_entregar_avisos', '1') ON CONFLICT DO NOTHING RETURNING 1
)
UPDATE usuarios SET avisos = array_append(avisos, 'por_entregar')
WHERE 'listo' = ANY(avisos) AND EXISTS (SELECT 1 FROM ins) AND NOT ('por_entregar' = ANY(avisos));

-- "Pendiente de entrega" (22-dic-2026): autos ya terminados que el mecánico saca del elevador y esperan
-- que el cliente los retire. Misma idea que En espera: una bahía de tipo 'entrega' que admite varios autos.
INSERT INTO bahias (nombre, tipo, orden) SELECT 'Pendiente de entrega', 'entrega', 21
 WHERE NOT EXISTS (SELECT 1 FROM bahias WHERE tipo = 'entrega') ON CONFLICT (nombre) DO NOTHING;

-- Dueño del auto al momento de cada mantención (30-dic-2026): así el historial muestra de quién era
-- el auto aunque después se venda y cambie de dueño. Las mantenciones antiguas toman el dueño actual.
ALTER TABLE mantenciones ADD COLUMN IF NOT EXISTS cliente_id INTEGER REFERENCES clientes(id);
UPDATE mantenciones m SET cliente_id = v.cliente_id FROM vehiculos v WHERE v.id = m.vehiculo_id AND m.cliente_id IS NULL AND v.cliente_id IS NOT NULL;
