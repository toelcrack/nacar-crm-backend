// Consulta de patentes en patenteschile.cl (API v1). Devuelve solo datos del vehículo
// (marca, modelo, año), nunca datos del dueño.
// La llave vive SOLO en la variable de entorno PATENTESCHILE_API_KEY (Railway -> Variables);
// nunca va en el código ni en el navegador. Sin llave, devuelve null y todo sigue como antes.
// Respuesta esperada: { encontrada, marca, modelo, anio_fabricacion }.

const http = require('http');
const https = require('https');

const BASE = process.env.PATENTESCHILE_BASE_URL || 'https://patenteschile.cl/api/v1/vehiculo/';

function mapearRespuesta(json) {
  if (!json || !json.encontrada) return null;
  return {
    marca: json.marca ? String(json.marca) : '',
    modelo: json.modelo ? String(json.modelo) : '',
    anio: json.anio_fabricacion != null ? String(json.anio_fabricacion) : '',
    combustible: '',
    motor: '',
    vin: '',
  };
}

function consultarPatenteChile(patente) {
  const key = process.env.PATENTESCHILE_API_KEY;
  if (!key) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const url = BASE + encodeURIComponent(patente);
    const mod = url.indexOf('https:') === 0 ? https : http;
    const req = mod.get(url, { headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' }, timeout: 8000 }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        if (res.statusCode === 404) return resolve(null);
        if (res.statusCode !== 200) return reject(new Error('patenteschile.cl respondió ' + res.statusCode));
        try { resolve(mapearRespuesta(JSON.parse(body))); } catch (e) { reject(new Error('Respuesta no válida de patenteschile.cl')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('patenteschile.cl: tiempo agotado')));
    req.on('error', reject);
  });
}

// Solo para diagnóstico (admin): devuelve qué respondió el servicio, sin exponer la llave.
function diagnosticar(patente) {
  const key = process.env.PATENTESCHILE_API_KEY;
  const out = { llaveConfigurada: !!key, largoLlave: key ? key.length : 0, url: BASE + encodeURIComponent(patente) };
  if (!key) return Promise.resolve(Object.assign(out, { resultado: 'Falta la variable PATENTESCHILE_API_KEY en Railway (o el servidor no se reinició después de crearla).' }));
  return new Promise((resolve) => {
    const mod = out.url.indexOf('https:') === 0 ? https : http;
    const req = mod.get(out.url, { headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' }, timeout: 8000 }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve(Object.assign(out, { status: res.statusCode, respuesta: body.slice(0, 400) })));
    });
    req.on('timeout', () => req.destroy(new Error('tiempo agotado')));
    req.on('error', (e) => resolve(Object.assign(out, { error: e.message })));
  });
}

module.exports = { consultarPatenteChile, mapearRespuesta, diagnosticar };
