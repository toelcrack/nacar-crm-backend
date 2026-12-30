const express = require('express');
const { pool } = require('../db');
const { requireAuth, requireAdmin, requireAcceso } = require('../auth');
const { consultarPatenteNacional } = require('../getapi');
const { consultarPatenteChile, diagnosticar } = require('../patenteschile');
const { sugerirFiltros } = require('../filtros');
const { resolverClienteId } = require('../clientes');
const { listarPendientes } = require('../pendientes');

// Cliente vinculado (agregado 14-sep-2026): "cliente_nombre"/"cliente_correo" siguen viniendo
// en la respuesta con esos mismos nombres (el frontend no cambia), pero ahora su valor sale del
// cliente vinculado por cliente_id — con las columnas viejas de texto suelto como red de
// seguridad (COALESCE) por si algún vehículo quedara sin cliente_id (ej. no se corrió todavía
// la migración en este servidor). Como en SQL una columna repetida en el SELECT se queda con el
// último valor asignado, poner este COALESCE después de "v.*" pisa el valor viejo sin romper
// nada de lo que ya lee `v.cliente_nombre`/`v.cliente_correo` en el resto del código.
const CAMPOS_VEHICULO_CON_CLIENTE = `
  v.*,
  COALESCE(c.nombre, v.cliente_nombre) AS cliente_nombre,
  COALESCE(c.correo, v.cliente_correo) AS cliente_correo,
  c.telefono AS cliente_telefono
`;

const router = express.Router();
router.use(requireAuth);

function safeInt(v) {
  const n = Number(v);
  return v !== '' && v != null && Number.isFinite(n) ? Math.round(n) : null;
}

// GET /api/vehiculos/pendientes-mantencion -> autos que vinieron a mantención y aún no tienen la
// mantención registrada (ver src/pendientes.js). Va antes de '/:id' para que no lo capture.
router.get('/pendientes-mantencion', async (req, res) => {
  try {
    res.json(await listarPendientes());
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('Error listando mantenciones pendientes:', e.message);
    res.json([]);
  }
});

// GET /api/vehiculos?q=texto  -> lista (busca por patente, marca, modelo, cliente)
router.get('/', async (req, res) => {
  const q = (req.query.q || '').trim();
  let r;
  if (q) {
    r = await pool.query(
      `SELECT ${CAMPOS_VEHICULO_CON_CLIENTE}, (SELECT COUNT(*) FROM mantenciones m WHERE m.vehiculo_id = v.id)::int AS mantenciones_count
       FROM vehiculos v
       LEFT JOIN clientes c ON c.id = v.cliente_id
       WHERE v.patente ILIKE $1 OR v.marca ILIKE $1 OR v.modelo ILIKE $1
         OR v.cliente_nombre ILIKE $1 OR c.nombre ILIKE $1
       ORDER BY v.creado_en DESC
       LIMIT 200`,
      [`%${q}%`]
    );
  } else {
    r = await pool.query(
      `SELECT ${CAMPOS_VEHICULO_CON_CLIENTE}, (SELECT COUNT(*) FROM mantenciones m WHERE m.vehiculo_id = v.id)::int AS mantenciones_count
       FROM vehiculos v
       LEFT JOIN clientes c ON c.id = v.cliente_id
       ORDER BY v.creado_en DESC
       LIMIT 200`
    );
  }
  // El historial de mantenciones lo ve solo el administrador (los mecánicos lo ven por auto,
  // desde Taller, cuando el auto está en el taller — ver /:id/historial-taller).
  if (req.usuario.rol !== 'admin') r.rows.forEach((v) => { delete v.mantenciones_count; });
  try {
    const pend = await listarPendientes();
    const porVeh = new Map(pend.map((p) => [p.vehiculo_id, p]));
    r.rows.forEach((v) => { const p = porVeh.get(v.id); if (p) { v.mantencion_pendiente = true; v.pendiente_dia = p.dia; } });
  } catch (e) { /* nunca debe romper la lista */ }
  res.json(r.rows);
});

// POST /api/vehiculos  -> crear vehiculo nuevo. Acepta clienteId (un cliente ya existente,
// elegido en un buscador) O clienteNombre/clienteCorreo (crea uno nuevo, o reusa uno existente
// si el correo ya está registrado — ver resolverClienteId en src/clientes.js) — así un cliente
// con dos autos queda con UN solo registro de cliente, no uno por auto.
router.post('/', async (req, res) => {
  const { patente, marca, modelo, anio, combustible, motor, vin, clienteId, clienteNombre, clienteCorreo, clienteTelefono } = req.body || {};
  const patenteLimpia = String(patente || '').trim().toUpperCase();
  if (!patenteLimpia) return res.status(400).json({ error: 'La patente es obligatoria.' });
  const comb = combustible === 'diesel' ? 'diesel' : 'bencina';
  try {
    const clienteIdResuelto = await resolverClienteId({ clienteId, clienteNombre, clienteCorreo, clienteTelefono });
    const r = await pool.query(
      `INSERT INTO vehiculos (patente, marca, modelo, anio, combustible, motor, vin, cliente_id, creado_por)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [patenteLimpia, marca || '', modelo || '', String(anio || ''), comb, (motor || '').trim(), (vin || '').trim().toUpperCase(), clienteIdResuelto, req.usuario.id]
    );
    res.status(201).json(r.rows[0]);
  } catch (e) {
    if (e.code === '23505') {
      return res.status(409).json({ error: 'Esa patente ya está registrada. Búscala en vez de crearla de nuevo.' });
    }
    // eslint-disable-next-line no-console
    console.error(e);
    res.status(500).json({ error: 'No se pudo guardar el vehículo.' });
  }
});

// GET /api/vehiculos/buscar/:patente -> coincidencia EXACTA por patente (no búsqueda difusa).
// Es lo que usa el Simulador de mantención para "reconocer" un auto:
//   1) Si ya está en la base del taller, se devuelve al instante desde ahí (_origen: 'base').
//   2) Si no está, y GETAPI_API_KEY está configurada (contratado 11-sep-2026), se consulta el
//      registro nacional de vehículos (GetAPI) por esa patente CADA VEZ que se busca — a
//      propósito no se guarda ni se cachea nada acá (decisión del usuario: prefiere pagar la
//      consulta de nuevo cada vez antes que meter una tabla de caché que en algún momento
//      pueda hacer más lento el CRM). El resultado se devuelve (_origen: 'api_nacional') SIN
//      insertarlo en "vehiculos" — el auto NO se registra como cliente del taller solo por
//      haber sido buscado; el frontend ofrece un botón para registrarlo recién cuando de
//      verdad se decide darle un servicio (ver registrarVehiculoIdentificado en app.js).
//   3) Si ni la base propia ni el registro nacional la tienen (o la API falla por cualquier
//      motivo: key inválida, caída, timeout), se responde 404 y el frontend ofrece el
//      formulario de carga manual — nunca se bloquea al mecánico por un problema de la API.
// Agrega, sin poder nunca hacer fallar la respuesta del Simulador, las sugerencias de filtro
// (historial propio + catálogo Mann — ver src/filtros.js) al objeto del vehículo ya identificado.
async function conFiltrosSugeridos(vehiculo) {
  try {
    const filtrosSugeridos = await sugerirFiltros(vehiculo);
    return Object.assign({ filtrosSugeridos }, vehiculo);
  } catch (e) {
    // Si algo falla acá (ej. el catálogo Mann todavía no se importó), el Simulador sigue
    // funcionando igual, solo sin sugerencias de filtro.
    // eslint-disable-next-line no-console
    console.error('Error calculando filtrosSugeridos:', e.message);
    return Object.assign({ filtrosSugeridos: null }, vehiculo);
  }
}

// Diagnóstico (solo administradores): /api/vehiculos/diagnostico-patente/ABCD12
router.get('/diagnostico-patente/:patente', requireAdmin, async (req, res) => {
  res.json(await diagnosticar(String(req.params.patente || '').trim().toUpperCase()));
});

router.get('/buscar/:patente', async (req, res) => {
  const patenteLimpia = String(req.params.patente || '').trim().toUpperCase();
  if (!patenteLimpia) return res.status(400).json({ error: 'Falta la patente.' });

  const r = await pool.query(
    `SELECT ${CAMPOS_VEHICULO_CON_CLIENTE} FROM vehiculos v LEFT JOIN clientes c ON c.id = v.cliente_id WHERE v.patente = $1`,
    [patenteLimpia]
  );
  if (r.rows[0]) {
    const conFiltros = await conFiltrosSugeridos(r.rows[0]);
    return res.json(Object.assign({ _origen: 'base' }, conFiltros));
  }

  let datosNacionales = null;
  // 1º patenteschile.cl (si hay llave PATENTESCHILE_API_KEY); 2º GetAPI como respaldo.
  try {
    datosNacionales = await consultarPatenteChile(patenteLimpia);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('Error consultando patenteschile.cl para', patenteLimpia, '-', e.message);
  }
  try {
    if (!datosNacionales) datosNacionales = await consultarPatenteNacional(patenteLimpia);
  } catch (e) {
    // No bloquea al mecánico: se loguea para que el administrador note si la key quedó mal
    // configurada o el servicio está caído, y se sigue igual al flujo de carga manual.
    // eslint-disable-next-line no-console
    console.error('Error consultando GetAPI para', patenteLimpia, '-', e.message);
  }

  if (!datosNacionales) {
    return res.status(404).json({
      error: 'No encontrado en la base del taller ni en el registro nacional.',
      consultoRegistroNacional: !!(process.env.GETAPI_API_KEY || process.env.PATENTESCHILE_API_KEY),
    });
  }

  const conFiltros = await conFiltrosSugeridos(datosNacionales);
  res.json(Object.assign({ _origen: 'api_nacional', patente: patenteLimpia }, conFiltros));
});

// GET /api/vehiculos/:id  -> detalle + historial de mantenciones
router.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const v = await pool.query(
    `SELECT ${CAMPOS_VEHICULO_CON_CLIENTE} FROM vehiculos v LEFT JOIN clientes c ON c.id = v.cliente_id WHERE v.id = $1`,
    [id]
  );
  if (!v.rows[0]) return res.status(404).json({ error: 'Vehículo no encontrado.' });
  const m = await pool.query(
    `SELECT mant.*, uc.nombre AS creado_por_nombre, ue.nombre AS editado_por_nombre, cd.nombre AS dueno_nombre
     FROM mantenciones mant
     LEFT JOIN clientes cd ON cd.id = mant.cliente_id
     LEFT JOIN usuarios uc ON uc.id = mant.creado_por
     LEFT JOIN usuarios ue ON ue.id = mant.editado_por
     WHERE mant.vehiculo_id = $1
     ORDER BY mant.creado_en DESC`,
    [id]
  );
  // Los mecánicos no ven el historial general: solo el administrador.
  if (req.usuario.rol !== 'admin') return res.json({ vehiculo: v.rows[0], mantenciones: [], historial_oculto: true });
  // Todas las visitas al taller (no solo mantenciones): sirven para reabrir la orden y el informe de cada una.
  const vis = await pool.query(
    `SELECT c.id, c.fecha, c.hora_inicio, c.ingresado_en, c.listo_en, c.salida_en, c.kilometraje, c.nota, c.atrasado, b.nombre AS bahia, u.nombre AS mecanico,
            COALESCE((SELECT array_agg(t->>'nombre') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.tareas) = 'array' THEN c.tareas ELSE '[]'::jsonb END) t), '{}') AS trabajos
     FROM citas c LEFT JOIN bahias b ON b.id = c.bahia_id LEFT JOIN usuarios u ON u.id = c.ingresado_por
     WHERE c.vehiculo_id = $1 AND COALESCE(c.no_show, false) = false AND (c.ingresado_en IS NOT NULL OR c.fecha <= (now() AT TIME ZONE 'America/Santiago')::date)
     ORDER BY c.fecha DESC, c.hora_inicio DESC, c.id DESC`,
    [id]
  );
  res.json({ vehiculo: v.rows[0], mantenciones: m.rows, visitas: vis.rows });
});

// GET /api/vehiculos/:id/historial-taller -> historial de mantenciones de ESTE auto para el
// equipo de Taller, solo mientras el auto está en el taller: ingresado a un elevador/patio, o
// con cita hoy. Así un mecánico ve lo que ya se le hizo al auto que tiene delante, pero no puede
// recorrer el historial de cualquier auto. Sin costos (eso es solo del administrador).
router.get('/:id/historial-taller', requireAcceso('taller'), async (req, res) => {
  const id = Number(req.params.id);
  if (req.usuario.rol !== 'admin') {
    const e = await pool.query(
      `SELECT 1 FROM citas
       WHERE vehiculo_id = $1 AND COALESCE(no_show, false) = false
         AND ((ingresado_en IS NOT NULL AND salida_en IS NULL)
              OR fecha = (now() AT TIME ZONE 'America/Santiago')::date)
       LIMIT 1`,
      [id]
    );
    if (!e.rows[0]) return res.status(403).json({ error: 'Solo se puede ver el historial de un auto que está en el taller o con cita hoy.' });
  }
  const m = await pool.query(
    `SELECT mant.*, uc.nombre AS creado_por_nombre, ue.nombre AS editado_por_nombre, cd.nombre AS dueno_nombre
     FROM mantenciones mant
     LEFT JOIN clientes cd ON cd.id = mant.cliente_id
     LEFT JOIN usuarios uc ON uc.id = mant.creado_por
     LEFT JOIN usuarios ue ON ue.id = mant.editado_por
     WHERE mant.vehiculo_id = $1
     ORDER BY mant.creado_en DESC`,
    [id]
  );
  const filas = req.usuario.rol === 'admin' ? m.rows : m.rows.map((x) => { const y = Object.assign({}, x); delete y.costo; return y; });
  res.json({ mantenciones: filas });
});

// PUT /api/vehiculos/:id  -> editar datos del vehículo (administradores y quien puede editar la agenda, ej. el asesor). clienteId/
// clienteNombre/clienteCorreo funcionan igual que en el POST de creación.
router.put('/:id', requireAcceso('agenda_editar'), async (req, res) => {
  const id = Number(req.params.id);
  const { patente, marca, modelo, anio, combustible, motor, vin, clienteId, clienteNombre, clienteCorreo, clienteTelefono } = req.body || {};
  const patenteLimpia = String(patente || '').trim().toUpperCase();
  if (!patenteLimpia) return res.status(400).json({ error: 'La patente es obligatoria.' });
  const comb = combustible === 'diesel' ? 'diesel' : 'bencina';
  try {
    const actual = await pool.query('SELECT cliente_id FROM vehiculos WHERE id = $1', [id]);
    if (!actual.rows[0]) return res.status(404).json({ error: 'Vehículo no encontrado.' });
    const clienteIdResuelto = await resolverClienteId({
      clienteId, clienteNombre, clienteCorreo, clienteTelefono, clienteIdActual: actual.rows[0].cliente_id,
    });
    const r = await pool.query(
      `UPDATE vehiculos SET
         patente=$1, marca=$2, modelo=$3, anio=$4, combustible=$5, motor=$6, vin=$7, cliente_id=$8
       WHERE id=$9
       RETURNING *`,
      [patenteLimpia, marca || '', modelo || '', String(anio || ''), comb, (motor || '').trim(), (vin || '').trim().toUpperCase(), clienteIdResuelto, id]
    );
    if (!r.rows[0]) return res.status(404).json({ error: 'Vehículo no encontrado.' });
    res.json(r.rows[0]);
  } catch (e) {
    if (e.code === '23505') {
      return res.status(409).json({ error: 'Esa patente ya está registrada en otro vehículo.' });
    }
    // eslint-disable-next-line no-console
    console.error(e);
    res.status(500).json({ error: 'No se pudo actualizar el vehículo.' });
  }
});

// PUT /api/vehiculos/:id/cliente  -> reasignar el dueño de un vehículo (administradores y quien puede editar la agenda) —
// para el caso real "este auto se vendió, ahora es de otra persona": el auto conserva toda su
// patente/marca/modelo/motor e historial de mantenciones intacto, solo cambia a quién pertenece.
// Acepta clienteId (cliente ya existente) o clienteNombre/clienteCorreo (crea uno nuevo, o reusa
// uno existente con ese correo).
router.put('/:id/cliente', requireAcceso('agenda_editar'), async (req, res) => {
  const id = Number(req.params.id);
  const { clienteId, clienteNombre, clienteCorreo, clienteTelefono } = req.body || {};
  try {
    const clienteIdResuelto = await resolverClienteId({ clienteId, clienteNombre, clienteCorreo, clienteTelefono });
    if (!clienteIdResuelto) return res.status(400).json({ error: 'Indica el cliente (elige uno existente o escribe uno nuevo).' });
    const r = await pool.query(
      `UPDATE vehiculos SET cliente_id = $1 WHERE id = $2 RETURNING id, patente, cliente_id`,
      [clienteIdResuelto, id]
    );
    if (!r.rows[0]) return res.status(404).json({ error: 'Vehículo no encontrado.' });
    const c = await pool.query('SELECT id, nombre, correo FROM clientes WHERE id = $1', [clienteIdResuelto]);
    res.json(Object.assign({}, r.rows[0], { cliente: c.rows[0] }));
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(e);
    res.status(500).json({ error: 'No se pudo cambiar el dueño del vehículo.' });
  }
});

// DELETE /api/vehiculos/:id  -> eliminar vehículo y todo su historial de mantenciones (solo administrador)
router.delete('/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const r = await pool.query('DELETE FROM vehiculos WHERE id=$1 RETURNING id', [id]);
  if (!r.rows[0]) return res.status(404).json({ error: 'Vehículo no encontrado.' });
  res.json({ ok: true });
});

// POST /api/vehiculos/:id/mantenciones  -> agregar mantencion al historial (cualquier usuario autenticado)
router.post('/:id/mantenciones', async (req, res) => {
  const vehiculoId = Number(req.params.id);
  const b = req.body || {};

  const FILTROS = [
    { marcado: 'filtroAire', codigo: 'filtroAireCodigo', nombre: 'filtro de aire' },
    { marcado: 'filtroPolen', codigo: 'filtroPolenCodigo', nombre: 'filtro de polen' },
    { marcado: 'filtroAceite', codigo: 'filtroAceiteCodigo', nombre: 'filtro de aceite' },
    { marcado: 'filtroCombustible', codigo: 'filtroCombustibleCodigo', nombre: 'filtro de combustible' },
  ];
  for (const f of FILTROS) {
    if (b[f.marcado] && !String(b[f.codigo] || '').trim()) {
      return res.status(400).json({ error: `Pusiste el ${f.nombre} — falta el código del repuesto.` });
    }
  }
  const hayAlgo = FILTROS.some((f) => b[f.marcado]) || (b.aceite && String(b.aceite).trim()) || (b.notas && String(b.notas).trim());
  if (!b.fecha || !hayAlgo) {
    return res.status(400).json({ error: 'Completa la fecha y al menos un repuesto, el aceite o una nota.' });
  }

  const v = await pool.query('SELECT id FROM vehiculos WHERE id = $1', [vehiculoId]);
  if (!v.rows[0]) return res.status(404).json({ error: 'Vehículo no encontrado.' });

  const r = await pool.query(
    `INSERT INTO mantenciones
      (vehiculo_id, fecha, km, tecnico, costo, motor, aceite, litros,
       filtro_aire, filtro_aire_codigo, filtro_polen, filtro_polen_codigo,
       filtro_aceite, filtro_aceite_codigo, filtro_combustible, filtro_combustible_codigo,
       notas, creado_por, cliente_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,(SELECT cliente_id FROM vehiculos WHERE id = $1))
     RETURNING *`,
    [
      vehiculoId,
      b.fecha,
      safeInt(b.km),
      b.tecnico || '',
      safeInt(b.costo),
      b.motor || '',
      b.aceite || '',
      b.litros || '',
      !!b.filtroAire, b.filtroAire ? b.filtroAireCodigo : null,
      !!b.filtroPolen, b.filtroPolen ? b.filtroPolenCodigo : null,
      !!b.filtroAceite, b.filtroAceite ? b.filtroAceiteCodigo : null,
      !!b.filtroCombustible, b.filtroCombustible ? b.filtroCombustibleCodigo : null,
      b.notas || '',
      req.usuario.id,
    ]
  );
  res.status(201).json(r.rows[0]);
});

module.exports = router;
