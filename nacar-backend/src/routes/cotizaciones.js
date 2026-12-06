// Cotizaciones por marca/modelo. El administrador las carga en el CRM; la página Cotizador de la web
// (Shopify) consulta GET /api/cotizaciones/publico con los datos del auto y muestra al instante las que coinciden.
const express = require('express');
const cors = require('cors');
const { pool } = require('../db');
const { requireAuth, requireAdmin } = require('../auth');

const router = express.Router();
const ORIGENES_WEB = ['https://tallernacarautomotriz.cl', 'https://www.tallernacarautomotriz.cl'];
const corsWeb = cors({ origin: ORIGENES_WEB, methods: ['GET', 'OPTIONS'], maxAge: 3600 });
const BASE_PUBLICA = process.env.PUBLIC_BASE_URL || 'https://agenda.tallernacarautomotriz.cl';

function norm(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
}
function limpiar(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim().slice(0, max);
}
function entero(v) {
  const n = Number(String(v == null ? '' : v).replace(/[^\d]/g, ''));
  return Number.isFinite(n) && String(v).trim() !== '' ? n : null;
}

// Límite simple por IP (en memoria).
const porIp = new Map();
function excede(ip) {
  const ahora = Date.now();
  const l = (porIp.get(ip) || []).filter((t) => ahora - t < 3600000);
  if (l.length >= 120) { porIp.set(ip, l); return true; }
  l.push(ahora); porIp.set(ip, l);
  if (porIp.size > 5000) porIp.clear();
  return false;
}

router.options('/publico', corsWeb);
// GET /api/cotizaciones/publico?marca=&modelo=&anio=&motor=&combustible=
router.get('/publico', corsWeb, async (req, res) => {
  try {
    const origen = req.headers.origin;
    if (origen && !ORIGENES_WEB.includes(origen)) return res.status(403).json({ error: 'Origen no permitido.' });
    const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
    if (excede(xf)) return res.status(429).json({ error: 'Demasiadas consultas.' });
    const marca = norm(req.query.marca), modelo = norm(req.query.modelo);
    if (!marca || !modelo) return res.json([]);
    const anio = entero(req.query.anio);
    const motor = norm(req.query.motor);
    const comb = norm(req.query.combustible);
    const r = await pool.query(
      `SELECT id, marca, modelo, anio_desde, anio_hasta, motor, combustible, titulo, trabajos, precio, (foto IS NOT NULL AND foto <> '') AS tiene_foto,
              EXTRACT(EPOCH FROM actualizado_en)::bigint AS v
       FROM cotizaciones WHERE activo ORDER BY precio ASC, id ASC`
    );
    const coinciden = r.rows.filter((c) => {
      if (norm(c.marca) !== marca || norm(c.modelo) !== modelo) return false;
      if (anio && c.anio_desde && anio < c.anio_desde) return false;
      if (anio && c.anio_hasta && anio > c.anio_hasta) return false;
      if (c.motor && motor && !(motor === norm(c.motor) || motor.indexOf(norm(c.motor)) >= 0)) return false;
      if (c.combustible && comb && norm(c.combustible) !== comb) return false;
      return true;
    }).slice(0, 6);
    res.json(coinciden.map((c) => ({
      id: c.id, titulo: c.titulo, trabajos: c.trabajos || '', precio: c.precio,
      foto_url: c.tiene_foto ? `${BASE_PUBLICA}/api/cotizaciones/foto/${c.id}?v=${c.v}` : null,
    })));
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(e);
    res.status(500).json({ error: 'No se pudo consultar.' });
  }
});

// GET /api/cotizaciones/foto/:id  -> imagen (pública, para el <img> de la web)
router.get('/foto/:id', async (req, res) => {
  try {
    const r = await pool.query('SELECT foto FROM cotizaciones WHERE id = $1 AND activo', [Number(req.params.id)]);
    const f = r.rows[0] && r.rows[0].foto;
    const m = f && /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(f);
    if (!m) return res.status(404).end();
    res.set('Content-Type', m[1]);
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(Buffer.from(m[2], 'base64'));
  } catch (e) { res.status(500).end(); }
});

// ---- Administración (solo administradores) ----
router.use(requireAuth, requireAdmin);

function leer(b) {
  const marca = limpiar(b.marca, 40), modelo = limpiar(b.modelo, 60), titulo = limpiar(b.titulo, 120);
  const precio = entero(b.precio);
  if (!marca || !modelo) return { error: 'Indica la marca y el modelo.' };
  if (!titulo) return { error: 'Escribe un título (por ejemplo "Mantención 60.000 km").' };
  if (precio == null || precio <= 0 || precio > 100000000) return { error: 'Escribe un precio válido.' };
  const foto = typeof b.foto === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(b.foto) && b.foto.length < 1500000 ? b.foto : null;
  return {
    v: {
      marca, modelo, titulo, precio, foto,
      anio_desde: entero(b.anio_desde), anio_hasta: entero(b.anio_hasta),
      motor: limpiar(b.motor, 30) || null,
      combustible: ['Bencina', 'Diésel', 'Híbrido', 'Eléctrico'].includes(b.combustible) ? b.combustible : null,
      trabajos: limpiar(b.trabajos, 2000) || null,
      activo: b.activo !== false,
    },
  };
}

router.get('/', async (req, res) => {
  try {
    const r = await pool.query(`SELECT id, marca, modelo, anio_desde, anio_hasta, motor, combustible, titulo, trabajos, precio, activo,
      (foto IS NOT NULL AND foto <> '') AS tiene_foto FROM cotizaciones ORDER BY LOWER(marca), LOWER(modelo), precio`);
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: 'No se pudieron cargar las cotizaciones.' }); }
});

router.get('/:id', async (req, res) => {
  try {
    const r = await pool.query('SELECT * FROM cotizaciones WHERE id = $1', [Number(req.params.id)]);
    if (!r.rows[0]) return res.status(404).json({ error: 'No encontrada.' });
    res.json(r.rows[0]);
  } catch (e) { res.status(500).json({ error: 'No se pudo cargar.' }); }
});

router.post('/', async (req, res) => {
  const { v, error } = leer(req.body || {});
  if (error) return res.status(400).json({ error });
  try {
    const r = await pool.query(
      `INSERT INTO cotizaciones (marca, modelo, anio_desde, anio_hasta, motor, combustible, titulo, trabajos, precio, foto, activo)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [v.marca, v.modelo, v.anio_desde, v.anio_hasta, v.motor, v.combustible, v.titulo, v.trabajos, v.precio, v.foto, v.activo]
    );
    res.status(201).json({ id: r.rows[0].id });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(e);
    res.status(500).json({ error: 'No se pudo guardar la cotización.' });
  }
});

router.put('/:id', async (req, res) => {
  const b = req.body || {};
  const { v, error } = leer(b);
  if (error) return res.status(400).json({ error });
  try {
    // Si no viene foto nueva, se conserva la que tenía (a menos que se pida quitarla).
    const r = await pool.query(
      `UPDATE cotizaciones SET marca=$1, modelo=$2, anio_desde=$3, anio_hasta=$4, motor=$5, combustible=$6, titulo=$7, trabajos=$8,
         precio=$9, foto = CASE WHEN $10::boolean THEN NULL WHEN $11::text IS NOT NULL THEN $11 ELSE foto END, activo=$12, actualizado_en=now()
       WHERE id=$13 RETURNING id`,
      [v.marca, v.modelo, v.anio_desde, v.anio_hasta, v.motor, v.combustible, v.titulo, v.trabajos, v.precio, b.quitar_foto === true, v.foto, v.activo, Number(req.params.id)]
    );
    if (!r.rows[0]) return res.status(404).json({ error: 'No encontrada.' });
    res.json({ ok: true });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(e);
    res.status(500).json({ error: 'No se pudo actualizar la cotización.' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM cotizaciones WHERE id = $1', [Number(req.params.id)]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: 'No se pudo borrar.' }); }
});

module.exports = router;
