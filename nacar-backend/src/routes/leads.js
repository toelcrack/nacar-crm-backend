// Leads: solicitudes de cotización que llegan desde la web (página Cotizador de Shopify).
// - POST /api/leads/publico  -> SIN login, lo llama el formulario de la web (CORS solo para el sitio).
// - El resto de las rutas son para el equipo (administradores y cuentas que pueden editar la agenda).
const express = require('express');
const cors = require('cors');
const { pool } = require('../db');
const { requireAuth, requireAcceso } = require('../auth');
const { avisarLead } = require('../push');
const { resolverClienteId } = require('../clientes');

const router = express.Router();

// Al arrancar el servidor se crea la tabla de leads si falta (es el tramo "Leads" de esquema.sql,
// que es idempotente), así un deploy nunca queda esperando una migración manual. Nunca tumba el servidor.
(async () => {
  try {
    const fs = require('fs');
    const path = require('path');
    const sql = fs.readFileSync(path.join(__dirname, '..', 'migrate', 'esquema.sql'), 'utf8');
    const i = sql.indexOf('-- Leads (6-dic-2026)');
    if (i >= 0) await pool.query(sql.slice(i));
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('No se pudo preparar la tabla de leads:', e.message);
  }
})();

const ORIGENES_WEB = ['https://tallernacarautomotriz.cl', 'https://www.tallernacarautomotriz.cl'];
const corsWeb = cors({ origin: ORIGENES_WEB, methods: ['POST', 'OPTIONS'], maxAge: 86400 });

// Límite simple por IP y por teléfono (en memoria): frena el spam sin pedir nada al cliente.
const porIp = new Map();
const porTel = new Map();
function excede(mapa, clave, max, ventanaMs) {
  const ahora = Date.now();
  const lista = (mapa.get(clave) || []).filter((t) => ahora - t < ventanaMs);
  if (lista.length >= max) { mapa.set(clave, lista); return true; }
  lista.push(ahora);
  mapa.set(clave, lista);
  if (mapa.size > 5000) { for (const k of mapa.keys()) { mapa.delete(k); if (mapa.size < 2500) break; } }
  return false;
}
function ipDe(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || req.socket.remoteAddress || '';
}
// Servicios que el cliente puede marcar en el formulario de la web (uno o varios).
const SERVICIOS = ['Mantención por kilometraje', 'Frenos', 'Alineación y balanceo', 'Otro'];
function serviciosDe(v) {
  const lista = Array.isArray(v) ? v : String(v == null ? '' : v).split(',');
  const elegidos = SERVICIOS.filter((s) => lista.some((x) => String(x).trim() === s));
  return elegidos.length ? elegidos.join(', ') : null;
}
function limpiar(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

router.options('/publico', corsWeb);
router.post('/publico', corsWeb, async (req, res) => {
  try {
    // Si el navegador dice de qué sitio viene y no es la web del taller, se rechaza.
    const origen = req.headers.origin;
    if (origen && !ORIGENES_WEB.includes(origen)) return res.status(403).json({ error: 'Origen no permitido.' });
    const b = req.body || {};
    // Campo trampa: las personas no lo ven ni lo llenan; los robots sí. Se responde "ok" sin guardar.
    if (limpiar(b.sitio_web, 100)) return res.json({ ok: true });
    const nombre = limpiar(limpiar(b.nombre, 50) + ' ' + limpiar(b.apellido, 50), 100);
    const apellido = limpiar(b.apellido, 50);
    const motor = limpiar(b.motor, 30);
    const combustibleTxt = ['Bencina', 'Diésel', 'Híbrido', 'Eléctrico'].find((c) => c === limpiar(b.combustible, 20)) || '';
    const telefono = limpiar(b.telefono, 30);
    const correo = limpiar(b.correo, 120).toLowerCase();
    const digitos = telefono.replace(/\D/g, '');
    const patente = limpiar(b.patente, 12).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const marca = limpiar(b.marca, 40);
    const modelo = limpiar(b.modelo, 60);
    const anio = limpiar(b.anio, 8);
    if (!limpiar(b.nombre, 50)) return res.status(400).json({ error: 'Escribe tu nombre.' });
    if (!apellido) return res.status(400).json({ error: 'Escribe tu apellido.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(correo)) return res.status(400).json({ error: 'Escribe un correo válido.' });
    if (digitos.length < 8 || digitos.length > 13) return res.status(400).json({ error: 'Escribe un teléfono válido, para poder escribirte por WhatsApp.' });
    if (!marca || !modelo) return res.status(400).json({ error: 'Indica la marca y el modelo de tu auto.' });
    if (!combustibleTxt) return res.status(400).json({ error: 'Indica el combustible de tu auto.' });
    if (!/^\d{4}$/.test(anio)) return res.status(400).json({ error: 'Indica el año de tu auto.' });
    if (!/^[A-Z0-9]{5,6}$/.test(patente) || !/[A-Z]/.test(patente) || !/[0-9]/.test(patente)) return res.status(400).json({ error: 'Escribe la patente de tu auto (por ejemplo ABCD12).' });
    if (excede(porIp, ipDe(req), 6, 60 * 60 * 1000) || excede(porTel, digitos, 4, 24 * 60 * 60 * 1000)) {
      return res.status(429).json({ error: 'Ya recibimos tu solicitud. Si es urgente, escríbenos por WhatsApp.' });
    }
    // Cliente y auto quedan ingresados en el CRM al tiro, unidos. Si el cliente ya existía (mismo correo
    // o teléfono) se reutiliza; si la patente ya existía, no se pisan sus datos (solo se le asigna dueño si no tenía).
    let clienteId = null;
    let vehiculoId = null;
    let vehiculoCreado = false;
    try {
      clienteId = await resolverClienteId({ clienteNombre: nombre, clienteCorreo: correo, clienteTelefono: telefono });
      const v = await pool.query('SELECT id, cliente_id FROM vehiculos WHERE patente = $1', [patente]);
      if (v.rows[0]) {
        vehiculoId = v.rows[0].id;
        if (!v.rows[0].cliente_id && clienteId) await pool.query('UPDATE vehiculos SET cliente_id = $1 WHERE id = $2', [clienteId, vehiculoId]);
      } else {
        const nv = await pool.query(
          `INSERT INTO vehiculos (patente, marca, modelo, anio, combustible, motor, cliente_id) VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (patente) DO NOTHING RETURNING id`,
          [patente, marca, modelo, anio, combustibleTxt === 'Diésel' ? 'diesel' : 'bencina', (motor + (combustibleTxt === 'Híbrido' || combustibleTxt === 'Eléctrico' ? ' ' + combustibleTxt.toLowerCase() : '')).slice(0, 40), clienteId]
        );
        if (nv.rows[0]) { vehiculoId = nv.rows[0].id; vehiculoCreado = true; }
      }
    } catch (e) {
      // Si falla el vínculo con el CRM, el lead se guarda igual (no se pierde la solicitud).
      // eslint-disable-next-line no-console
      console.error('Lead: no se pudo crear el cliente/vehículo:', e.message);
    }
    const r = await pool.query(
      `INSERT INTO leads (nombre, telefono, correo, marca, modelo, anio, kilometraje, patente, mensaje, origen, vehiculo_id, cliente_id, vehiculo_creado, motor, combustible, servicios)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
      [nombre, telefono, correo, marca, modelo, anio, limpiar(b.kilometraje, 12) || null, patente, limpiar(b.mensaje, 500) || null,
        limpiar(b.origen, 40) || 'web-cotizador', vehiculoId, clienteId, vehiculoCreado, motor, combustibleTxt, serviciosDe(b.servicios)]
    );
    avisarLead(r.rows[0]); // sin await: el aviso nunca debe demorar ni romper la respuesta
    res.json({ ok: true });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(e);
    res.status(500).json({ error: 'No pudimos registrar tu solicitud. Escríbenos por WhatsApp.' });
  }
});

// ---- Rutas del equipo ----
router.use(requireAuth, requireAcceso('leads'));

// Deja unidos lead, cliente y auto: crea el cliente si faltaba, le pone el teléfono si no tenía y se lo
// asigna al auto cuando éste no tenía dueño (así la cita y el aviso por WhatsApp leen bien al cliente).
async function vincularLead(leadId) {
  const l = (await pool.query('SELECT * FROM leads WHERE id = $1', [leadId])).rows[0];
  if (!l) return null;
  let clienteId = l.cliente_id;
  if (!clienteId) {
    clienteId = await resolverClienteId({ clienteNombre: l.nombre, clienteCorreo: l.correo, clienteTelefono: l.telefono });
  }
  let vehiculoId = l.vehiculo_id;
  if (!vehiculoId && l.patente) {
    const v = await pool.query('SELECT id FROM vehiculos WHERE patente = $1', [l.patente]);
    if (v.rows[0]) vehiculoId = v.rows[0].id;
  }
  if (clienteId) {
    await pool.query("UPDATE clientes SET telefono = $1, actualizado_en = now() WHERE id = $2 AND (telefono IS NULL OR telefono = '')", [l.telefono, clienteId]);
    if (vehiculoId) await pool.query('UPDATE vehiculos SET cliente_id = $1 WHERE id = $2 AND cliente_id IS NULL', [clienteId, vehiculoId]);
  }
  await pool.query('UPDATE leads SET cliente_id = COALESCE(cliente_id, $1), vehiculo_id = COALESCE(vehiculo_id, $2) WHERE id = $3', [clienteId || null, vehiculoId || null, leadId]);
  return { clienteId, vehiculoId };
}

const SELECT = `SELECT l.*, ci.c_id AS cita_ref, ci.cita_fecha, ci.cita_hora, ci.cita_confirmada, ci.cita_respuesta, ci.cita_no_show, v.marca AS v_marca, v.modelo AS v_modelo, cv.nombre AS v_cliente,
                       u.nombre AS atendido_por_nombre
                FROM leads l
                LEFT JOIN LATERAL (
                  SELECT c.id AS c_id, c.fecha AS cita_fecha, c.hora_inicio AS cita_hora, c.confirmada_cliente AS cita_confirmada,
                         c.respuesta_cliente AS cita_respuesta, c.no_show AS cita_no_show
                  FROM citas c
                  WHERE c.id = l.cita_id
                     OR (l.cita_id IS NULL AND l.estado = 'agendado' AND l.vehiculo_id IS NOT NULL AND c.vehiculo_id = l.vehiculo_id AND c.ingresado_en IS NULL)
                  ORDER BY (c.id = l.cita_id) DESC, c.id DESC LIMIT 1
                ) ci ON true
                LEFT JOIN vehiculos v ON v.id = l.vehiculo_id
                LEFT JOIN clientes cv ON cv.id = v.cliente_id
                LEFT JOIN usuarios u ON u.id = l.atendido_por`;

// GET /api/leads?estado=nuevo|contactado|agendado|perdido|abiertos (por defecto: todos, lo nuevo primero)
router.get('/', async (req, res) => {
  try {
    const e = String(req.query.estado || '');
    let where = '';
    const params = [];
    if (['nuevo', 'contactado', 'agendado', 'perdido'].includes(e)) { params.push(e); where = 'WHERE l.estado = $1'; }
    else if (e === 'abiertos') where = "WHERE l.estado IN ('nuevo','contactado') OR (l.estado = 'agendado' AND ci.c_id IS NOT NULL AND NOT COALESCE(ci.cita_confirmada, false) AND COALESCE(ci.cita_no_show, false) = false AND ci.cita_fecha >= (now() AT TIME ZONE 'America/Santiago')::date - 1)";
    const r = await pool.query(`${SELECT} ${where} ORDER BY (l.estado = 'nuevo') DESC, l.creado_en DESC LIMIT 300`, params);
    res.json(r.rows);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err);
    res.status(500).json({ error: 'No se pudieron cargar los leads.' });
  }
});

// GET /api/leads/nuevos -> cantidad de leads sin atender (para la insignia de la pestaña)
// POST /api/leads/:id/vincular -> deja unidos lead, cliente y auto (lo usa el botón de confirmar la hora).
router.post('/:id/vincular', requireAuth, requireAcceso('leads'), async (req, res) => {
  try {
    const r = await vincularLead(Number(req.params.id));
    if (!r) return res.status(404).json({ error: 'Lead no encontrado.' });
    res.json({ ok: true });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(e);
    res.status(500).json({ error: 'No se pudo unir el cliente.' });
  }
});

router.get('/nuevos', async (req, res) => {
  try {
    const r = await pool.query("SELECT COUNT(*)::int AS n FROM leads WHERE estado = 'nuevo'");
    res.json({ n: r.rows[0].n });
  } catch (e) { res.json({ n: 0 }); }
});

// PATCH /api/leads/:id { estado?, nota? }
router.patch('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  const estados = ['nuevo', 'contactado', 'agendado', 'perdido'];
  const estado = estados.includes(b.estado) ? b.estado : null;
  const nota = typeof b.nota === 'string' ? limpiar(b.nota, 500) : null;
  if (!id || (!estado && nota === null)) return res.status(400).json({ error: 'Nada que actualizar.' });
  try {
    const r = await pool.query(
      `UPDATE leads SET
         estado = COALESCE($1, estado),
         nota = CASE WHEN $2::text IS NULL THEN nota ELSE NULLIF($2::text, '') END,
         atendido_por = CASE WHEN $1::text IS NULL THEN atendido_por WHEN $1 = 'nuevo' THEN NULL ELSE $3 END,
         atendido_en = CASE WHEN $1::text IS NULL THEN atendido_en WHEN $1 = 'nuevo' THEN NULL ELSE now() END
       WHERE id = $4 RETURNING id`,
      [estado, nota, req.usuario.id, id]
    );
    if (!r.rows[0]) return res.status(404).json({ error: 'Lead no encontrado.' });
    const full = await pool.query(`${SELECT} WHERE l.id = $1`, [id]);
    res.json(full.rows[0]);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err);
    res.status(500).json({ error: 'No se pudo actualizar el lead.' });
  }
});

// DELETE /api/leads/:id -> solo administradores
router.delete('/:id', async (req, res) => {
  if (req.usuario.rol !== 'admin') return res.status(403).json({ error: 'Solo un administrador puede borrar un lead.' });
  try {
    await pool.query('DELETE FROM leads WHERE id = $1', [Number(req.params.id)]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: 'No se pudo borrar el lead.' }); }
});

router.vincularLead = vincularLead;
module.exports = router;
