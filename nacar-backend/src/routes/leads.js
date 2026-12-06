// Leads: solicitudes de cotización que llegan desde la web (página Cotizador de Shopify).
// - POST /api/leads/publico  -> SIN login, lo llama el formulario de la web (CORS solo para el sitio).
// - El resto de las rutas son para el equipo (administradores y cuentas que pueden editar la agenda).
const express = require('express');
const cors = require('cors');
const { pool } = require('../db');
const { requireAuth, requireAcceso } = require('../auth');
const { avisarLead } = require('../push');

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
    const nombre = limpiar(b.nombre, 80);
    const telefono = limpiar(b.telefono, 30);
    const digitos = telefono.replace(/\D/g, '');
    if (!nombre) return res.status(400).json({ error: 'Escribe tu nombre.' });
    if (digitos.length < 8 || digitos.length > 13) return res.status(400).json({ error: 'Escribe un teléfono válido, para poder escribirte por WhatsApp.' });
    if (excede(porIp, ipDe(req), 6, 60 * 60 * 1000) || excede(porTel, digitos, 4, 24 * 60 * 60 * 1000)) {
      return res.status(429).json({ error: 'Ya recibimos tu solicitud. Si es urgente, escríbenos por WhatsApp.' });
    }
    const patente = limpiar(b.patente, 12).toUpperCase().replace(/[^A-Z0-9]/g, '');
    let vehiculoId = null;
    if (patente) {
      const v = await pool.query('SELECT id FROM vehiculos WHERE patente = $1', [patente]);
      if (v.rows[0]) vehiculoId = v.rows[0].id;
    }
    const r = await pool.query(
      `INSERT INTO leads (nombre, telefono, marca, modelo, anio, kilometraje, patente, mensaje, origen, vehiculo_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [nombre, telefono, limpiar(b.marca, 40) || null, limpiar(b.modelo, 60) || null, limpiar(b.anio, 8) || null,
        limpiar(b.kilometraje, 12) || null, patente || null, limpiar(b.mensaje, 500) || null,
        limpiar(b.origen, 40) || 'web-cotizador', vehiculoId]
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
router.use(requireAuth, requireAcceso('agenda_editar'));

const SELECT = `SELECT l.*, v.marca AS v_marca, v.modelo AS v_modelo, v.cliente_nombre AS v_cliente,
                       u.nombre AS atendido_por_nombre
                FROM leads l
                LEFT JOIN vehiculos v ON v.id = l.vehiculo_id
                LEFT JOIN usuarios u ON u.id = l.atendido_por`;

// GET /api/leads?estado=nuevo|contactado|agendado|perdido|abiertos (por defecto: todos, lo nuevo primero)
router.get('/', async (req, res) => {
  try {
    const e = String(req.query.estado || '');
    let where = '';
    const params = [];
    if (['nuevo', 'contactado', 'agendado', 'perdido'].includes(e)) { params.push(e); where = 'WHERE l.estado = $1'; }
    else if (e === 'abiertos') where = "WHERE l.estado IN ('nuevo','contactado')";
    const r = await pool.query(`${SELECT} ${where} ORDER BY (l.estado = 'nuevo') DESC, l.creado_en DESC LIMIT 300`, params);
    res.json(r.rows);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err);
    res.status(500).json({ error: 'No se pudieron cargar los leads.' });
  }
});

// GET /api/leads/nuevos -> cantidad de leads sin atender (para la insignia de la pestaña)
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

module.exports = router;
