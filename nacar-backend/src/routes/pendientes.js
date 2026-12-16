// Pendientes del taller (ej. "piezas por cotizar" para una patente) y lista de compras con tickeo.
// Lo puede usar cualquier persona con sesión (mecánicos, Andy, Joaquín, administradores).
const express = require('express');
const { pool } = require('../db');
const { requireAuth } = require('../auth');

const router = express.Router();
router.use(requireAuth);

function limpiar(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
function patenteLimpia(v) {
  return String(v == null ? '' : v).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}
const TIPOS = ['pendiente', 'compra'];
const COLS = 'id, creado_en, tipo, texto, categoria, patente, hecho, hecho_en, creado_por, hecho_por';

// GET /api/pendientes?tipo=pendiente|compra -> primero lo no hecho (más nuevo abajo), luego lo hecho reciente.
router.get('/', async (req, res) => {
  try {
    const tipo = String(req.query.tipo || '');
    const r = await pool.query(
      `SELECT ${COLS} FROM pendientes
       WHERE ($1 = '' OR tipo = $1)
         AND (hecho = false OR hecho_en > now() - interval '3 days')
       ORDER BY hecho ASC, CASE WHEN hecho THEN NULL ELSE creado_en END ASC, hecho_en DESC
       LIMIT 500`,
      [TIPOS.includes(tipo) ? tipo : '']
    );
    res.json(r.rows);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(e);
    res.status(500).json({ error: 'No se pudieron cargar los pendientes.' });
  }
});

// POST /api/pendientes { tipo, texto, categoria?, patente? }. Para compras acepta varias líneas (una por ítem).
router.post('/', async (req, res) => {
  const b = req.body || {};
  const tipo = TIPOS.includes(b.tipo) ? b.tipo : 'pendiente';
  const categoria = limpiar(b.categoria, 40) || null;
  const patente = tipo === 'pendiente' ? (patenteLimpia(b.patente) || null) : null;
  const lineas = (tipo === 'compra' ? String(b.texto || '').split(/\r?\n/) : [String(b.texto || '')])
    .map((x) => limpiar(x, 300)).filter(Boolean).slice(0, 50);
  if (!lineas.length) return res.status(400).json({ error: 'Escribe qué es.' });
  try {
    const por = (req.usuario && req.usuario.nombre) || null;
    const filas = [];
    for (const t of lineas) {
      const r = await pool.query(
        `INSERT INTO pendientes (tipo, texto, categoria, patente, creado_por) VALUES ($1,$2,$3,$4,$5) RETURNING ${COLS}`,
        [tipo, t, categoria, patente, por]
      );
      filas.push(r.rows[0]);
    }
    res.status(201).json(filas);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(e);
    res.status(500).json({ error: 'No se pudo guardar.' });
  }
});

// PATCH /api/pendientes/:id { hecho?, texto?, categoria?, patente? }
router.patch('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Pendiente no válido.' });
  try {
    const sets = []; const vals = [];
    const add = (sql, v) => { vals.push(v); sets.push(sql.replace('?', '$' + vals.length)); };
    if (typeof b.hecho === 'boolean') {
      add('hecho = ?', b.hecho);
      if (b.hecho) { sets.push('hecho_en = now()'); add('hecho_por = ?', (req.usuario && req.usuario.nombre) || null); }
      else { sets.push('hecho_en = NULL'); sets.push('hecho_por = NULL'); }
    }
    if (b.texto !== undefined) { const t = limpiar(b.texto, 300); if (!t) return res.status(400).json({ error: 'Escribe qué es.' }); add('texto = ?', t); }
    if (b.categoria !== undefined) add('categoria = ?', limpiar(b.categoria, 40) || null);
    if (b.patente !== undefined) add('patente = ?', patenteLimpia(b.patente) || null);
    if (!sets.length) return res.status(400).json({ error: 'Nada que cambiar.' });
    vals.push(id);
    const r = await pool.query(`UPDATE pendientes SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING ${COLS}`, vals);
    if (!r.rows[0]) return res.status(404).json({ error: 'Ya no existe.' });
    res.json(r.rows[0]);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(e);
    res.status(500).json({ error: 'No se pudo actualizar.' });
  }
});

// DELETE /api/pendientes/hechos?tipo=compra -> borra los ya tickeados de esa lista ("limpiar lista")
router.delete('/hechos', async (req, res) => {
  const tipo = TIPOS.includes(req.query.tipo) ? req.query.tipo : null;
  if (!tipo) return res.status(400).json({ error: 'Falta la lista.' });
  try {
    const r = await pool.query('DELETE FROM pendientes WHERE tipo = $1 AND hecho = true', [tipo]);
    res.json({ ok: true, borrados: r.rowCount });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(e);
    res.status(500).json({ error: 'No se pudo limpiar.' });
  }
});

router.delete('/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Pendiente no válido.' });
  try {
    await pool.query('DELETE FROM pendientes WHERE id = $1', [id]);
    res.json({ ok: true });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(e);
    res.status(500).json({ error: 'No se pudo borrar.' });
  }
});

module.exports = router;
