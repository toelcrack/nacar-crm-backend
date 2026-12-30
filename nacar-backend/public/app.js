(function () {
  var usuarioActual = null;
  var detalleCache = {}; // id -> {vehiculo, mantenciones}
  var abiertoId = null;
  var timerBuscar = null;
  var marcasCache = [];
  var tecnicosCache = [];

  var FILTROS = [
    { chk: 'faire', cod: 'faire-cod', campo: 'filtroAire', campoCod: 'filtroAireCodigo', nombre: 'filtro de aire', etiqueta: 'Filtro de aire' },
    { chk: 'fpolen', cod: 'fpolen-cod', campo: 'filtroPolen', campoCod: 'filtroPolenCodigo', nombre: 'filtro de polen', etiqueta: 'Filtro de polen' },
    { chk: 'faceite', cod: 'faceite-cod', campo: 'filtroAceite', campoCod: 'filtroAceiteCodigo', nombre: 'filtro de aceite', etiqueta: 'Filtro de aceite' },
    { chk: 'fcombustible', cod: 'fcombustible-cod', campo: 'filtroCombustible', campoCod: 'filtroCombustibleCodigo', nombre: 'filtro de combustible', etiqueta: null },
  ];

  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    opts.credentials = 'include';
    if (opts.body && typeof opts.body !== 'string') opts.body = JSON.stringify(opts.body);
    return fetch('/api' + path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) { var e = new Error(data.error || 'Error'); e.status = r.status; e.data = data; throw e; }
        return data;
      });
    });
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fechaBonita(iso) {
    if (!iso) return '';
    var s = String(iso).slice(0, 10);
    var p = s.split('-');
    if (p.length !== 3) return s;
    return p[2] + '-' + p[1] + '-' + p[0];
  }
  function fechaHoraBonita(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return '';
    function pad(n) { return String(n).padStart(2, '0'); }
    return pad(d.getDate()) + '-' + pad(d.getMonth() + 1) + '-' + d.getFullYear() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  // Para timestamps reales (ej. ingresado_en) — a diferencia de horaCorta (que recorta un
  // string "HH:MM:SS" de un campo TIME), esto parte de un instante real y muestra la hora en
  // el huso horario del navegador de quien lo mira (el equipo del taller, en Chile).
  function horaDeTimestamp(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return '';
    function pad(n) { return String(n).padStart(2, '0'); }
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function avisar(msg, esError) {
    var a = document.getElementById('aviso');
    a.textContent = msg;
    a.classList.toggle('ok', !esError);
    a.classList.add('activo');
    clearTimeout(avisar._t);
    avisar._t = setTimeout(function () { a.classList.remove('activo'); }, 4500);
  }
  function avisarLogin(msg) {
    var a = document.getElementById('aviso-login');
    a.textContent = msg;
    a.classList.add('activo');
  }

  function labelCombustible(combustible) {
    return combustible === 'diesel' ? 'Filtro de petróleo' : 'Filtro de bencina';
  }
  function conCodigo(nombre, codigo) {
    return nombre + (codigo ? ' (' + escapeHtml(codigo) + ')' : '');
  }

  // ---------- Listas configurables (marcas y técnicos) ----------
  // Se usan en el form de vehículo (marca) y en el de mantención (técnico): un <select> con
  // las opciones guardadas + "+ Agregar nueva...", que revela un input para escribirla al toque
  // y la deja guardada en el servidor para la próxima vez, sin tener que pedir ayuda para agregarla.
  function cargarListasConfig() {
    return Promise.all([
      api('/configuracion/marcas').then(function (l) { marcasCache = l; }),
      api('/configuracion/tecnicos').then(function (l) { tecnicosCache = l; }),
    ]);
  }

  function idNueva(selectId) {
    var m = selectId.match(/^(.*?)(\d+)$/);
    return m ? m[1] + 'nueva-' + m[2] : selectId + '-nueva';
  }

  function opcionesSelect(lista, valorActual, etiquetaNueva) {
    var html = '<option value="">Selecciona...</option>';
    var yaIncluido = false;
    lista.forEach(function (it) {
      var sel = it.nombre === valorActual ? ' selected' : '';
      if (it.nombre === valorActual) yaIncluido = true;
      html += '<option value="' + escapeHtml(it.nombre) + '"' + sel + '>' + escapeHtml(it.nombre) + '</option>';
    });
    if (valorActual && !yaIncluido) {
      html += '<option value="' + escapeHtml(valorActual) + '" selected>' + escapeHtml(valorActual) + ' (no está en la lista)</option>';
    }
    html += '<option value="__nueva__">' + etiquetaNueva + '</option>';
    return html;
  }

  function ligarSelectNuevo(selectId) {
    var sel = document.getElementById(selectId);
    var inp = document.getElementById(idNueva(selectId));
    if (!sel || !inp) return;
    sel.onchange = function () {
      inp.hidden = sel.value !== '__nueva__';
      if (!inp.hidden) inp.focus();
    };
  }

  // Resuelve el valor final del select: si eligieron "+ Agregar nueva...", primero la guarda
  // en el servidor (y en la cache local) y devuelve su nombre; si no, devuelve lo ya seleccionado.
  function valorFinalDeSelect(selectId, tipo) {
    var sel = document.getElementById(selectId);
    var inp = document.getElementById(idNueva(selectId));
    if (sel.value === '__nueva__') {
      var nombre = (inp && inp.value ? inp.value : '').trim();
      if (!nombre) return Promise.resolve('');
      return api('/configuracion/' + tipo, { method: 'POST', body: { nombre: nombre } }).then(function (row) {
        var cache = tipo === 'marcas' ? marcasCache : tecnicosCache;
        if (!cache.some(function (it) { return it.id === row.id; })) cache.push(row);
        return row.nombre;
      });
    }
    return Promise.resolve(sel.value);
  }

  // ---------- Login ----------
  // ¿Esta persona puede entrar a la sección 'taller' o 'agenda'? Los administradores, a todo.
  function tieneAcceso(seccion) {
    return !!usuarioActual && (usuarioActual.rol === 'admin' || !!usuarioActual['acceso_' + seccion]);
  }

  // ¿Puede crear/mover/cancelar citas? (cuentas con la agenda en "solo ver" no; admins siempre)
  function puedeEditarAgenda() {
    if (!usuarioActual) return false;
    if (usuarioActual.rol === 'admin') return true;
    return usuarioActual.agenda_editar !== undefined ? !!usuarioActual.agenda_editar : tieneAcceso('agenda');
  }

  // Simulador: administradores, Andy (quien recibe y tiene Leads) o quien agenda sin ser mecánico de Taller.
  function puedeVerSimulador() {
    if (!usuarioActual) return false;
    if (usuarioActual.rol === 'admin' || usuarioActual.acceso_leads) return true;
    return puedeEditarAgenda() && !usuarioActual.acceso_taller;
  }

  function mostrarApp(usuario) {
    usuarioActual = usuario;
    document.getElementById('pantalla-login').hidden = true;
    document.getElementById('pantalla-app').hidden = false;
    document.getElementById('usuario-nombre').textContent = usuario.nombre;
    var chip = document.getElementById('usuario-rol-chip');
    chip.textContent = usuario.es_supremo ? 'Administrador supremo' : usuario.rol === 'admin' ? 'Administrador' : 'Mecánico / recepción';
    document.getElementById('btn-resumen').hidden = usuario.rol !== 'admin';
    cargarPendientesMant();
    cargarAvisoEntregas();
    document.getElementById('btn-taller').hidden = !tieneAcceso('taller');
    document.getElementById('btn-agenda').hidden = !tieneAcceso('agenda');
    document.getElementById('btn-leads').hidden = !tieneAcceso('leads');
    // El Simulador es solo para quien recibe y agenda (Andy) y los administradores; los mecánicos no lo ven (16-dic-2026).
    document.getElementById('btn-simulador').hidden = !puedeVerSimulador();
    iniciarBadgeLeads();
    document.getElementById('btn-equipo').hidden = usuario.rol !== 'admin';
    document.getElementById('btn-cotizaciones').hidden = usuario.rol !== 'admin';
    document.getElementById('btn-estadisticas').hidden = usuario.rol !== 'admin';
    document.getElementById('btn-configuracion').hidden = usuario.rol !== 'admin';
    cargarListasConfig().catch(function () {}); // si falla, los selects igual permiten "+ Agregar nueva..."
    cargarVehiculos();
    // Los accesos directos de la app (mantener apretado el ícono) abren /#agenda o /#taller.
    var destino = String(location.hash || '').replace('#', '');
    var btnDestino = document.getElementById('btn-' + destino);
    // Los mecánicos (cuentas no administradoras con Taller) arrancan en Taller y lo ven primero en
    // la barra de pestañas; el resto sigue empezando en Vehículos.
    var esMecanico = usuario.rol !== 'admin' && tieneAcceso('taller');
    if (esMecanico) {
      var btnT = document.getElementById('btn-taller');
      if (btnT.parentNode && btnT.parentNode.firstElementChild !== btnT) btnT.parentNode.insertBefore(btnT, btnT.parentNode.firstElementChild);
    }
    mostrarVista(destino && VISTAS.indexOf(destino) >= 0 && btnDestino && !btnDestino.hidden ? destino : (esMecanico ? 'taller' : (usuario.rol === 'admin' ? 'resumen' : 'vehiculos')));
  }
  function mostrarLogin() {
    usuarioActual = null;
    document.getElementById('pantalla-app').hidden = true;
    document.getElementById('pantalla-login').hidden = false;
  }

  // ---------- Navegación por pestañas (páginas separadas) ----------
  var VISTAS = ['resumen', 'vehiculos', 'agenda', 'leads', 'cotizaciones', 'taller', 'pendientes', 'simulador', 'equipo', 'estadisticas', 'configuracion'];
  function mostrarVista(nombre) {
    if (nombre === 'simulador' && !puedeVerSimulador()) nombre = 'vehiculos';
    VISTAS.forEach(function (v) {
      var sec = document.getElementById('vista-' + v);
      var btn = document.getElementById('btn-' + v);
      if (sec) sec.hidden = (v !== nombre);
      if (btn) btn.classList.toggle('activo', v === nombre);
    });
// Se agrega el refresco de "vehiculos" acá (15-sep-2026): antes solo se cargaba una vez al
    // iniciar sesión, así que un auto creado desde otra pantalla (ej. agendando con patente
    // nueva directo en el calendario) no aparecía hasta buscarlo a mano o recargar la página.
    if (nombre === 'resumen') cargarResumen();
    if (nombre === 'vehiculos') cargarVehiculos();
    if (nombre === 'leads') cargarLeads();
    if (nombre === 'cotizaciones') cargarCotizaciones();
    if (nombre === 'pendientes') cargarPendientes();
    if (nombre === 'taller') { histCache = {}; cargarBahias(); }
    if (nombre === 'agenda') cargarCalendarioSemana();
    if (nombre === 'simulador') { document.getElementById('sim-patente').focus(); }
    if (nombre === 'equipo') cargarEquipo();
    if (nombre === 'estadisticas') cargarEstadisticas();
    if (nombre === 'configuracion') cargarPanelConfiguracion();
  }
  // Al tocar una notificación con la app ya abierta, el link (/#taller, /#agenda) cambia de pestaña.
  window.addEventListener('hashchange', function () {
    var d = String(location.hash || '').replace('#', '');
    var b = document.getElementById('btn-' + d);
    var pantalla = document.getElementById('pantalla-app');
    if (pantalla && !pantalla.hidden && VISTAS.indexOf(d) >= 0 && b && !b.hidden) mostrarVista(d);
  });
  document.getElementById('btn-resumen').onclick = function () { mostrarVista('resumen'); };
  document.getElementById('btn-vehiculos').onclick = function () { mostrarVista('vehiculos'); };
  document.getElementById('btn-taller').onclick = function () { mostrarVista('taller'); };
  document.getElementById('btn-agenda').onclick = function () { mostrarVista('agenda'); };
  document.getElementById('btn-pendientes').onclick = function () { mostrarVista('pendientes'); };
  document.getElementById('btn-simulador').onclick = function () { mostrarVista('simulador'); };
  document.getElementById('btn-leads').onclick = function () { mostrarVista('leads'); };
  document.getElementById('btn-cotizaciones').onclick = function () { mostrarVista('cotizaciones'); };

  // ---------- Cotizaciones de la web (solo administradores) ----------
  var cotEditando = null;   // id que se está editando (null = nueva)
  var cotFoto = null;       // data URL de la foto nueva elegida
  var cotQuitarFoto = false;
  function pesos(n) { return '$' + Number(n).toLocaleString('es-CL'); }
  function redimensionarFoto(file, cb) {
    var rd = new FileReader();
    rd.onload = function () {
      var img = new Image();
      img.onload = function () {
        var max = 900, k = Math.min(1, max / Math.max(img.width, img.height));
        var c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        cb(c.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = function () { avisar('No se pudo leer esa imagen.', true); };
      img.src = rd.result;
    };
    rd.readAsDataURL(file);
  }
  function pintarPrevFoto(src) {
    var el = document.getElementById('cot-foto-prev');
    el.innerHTML = src ? '<img src="' + src + '" alt="" style="max-width:220px;max-height:140px;border-radius:10px;border:1px solid rgba(26,19,16,0.15)" /> <button class="btn-texto" type="button" id="cot-quitar-foto">Quitar foto</button>' : '';
    var q = document.getElementById('cot-quitar-foto');
    if (q) q.onclick = function () { cotFoto = null; cotQuitarFoto = true; document.getElementById('cot-foto').value = ''; pintarPrevFoto(''); };
  }
  function limpiarFormCot() {
    cotEditando = null; cotFoto = null; cotQuitarFoto = false;
    ['cot-marca', 'cot-modelo', 'cot-motor', 'cot-desde', 'cot-hasta', 'cot-titulo', 'cot-precio', 'cot-trabajos'].forEach(function (id) { document.getElementById(id).value = ''; });
    document.getElementById('cot-comb').value = ''; document.getElementById('cot-foto').value = ''; document.getElementById('cot-activo').checked = true;
    document.getElementById('cot-form-titulo').textContent = 'Nueva cotización';
    document.getElementById('cot-cancelar').hidden = true; pintarPrevFoto('');
  }
  function cargarCotizaciones() {
    document.getElementById('cot-marcas').innerHTML = marcasCache.map(function (m) { return '<option value="' + escapeHtml(m.nombre) + '"></option>'; }).join('');
    var cont = document.getElementById('cot-lista');
    api('/cotizaciones').then(function (lista) {
      if (!lista.length) { cont.innerHTML = '<p class="sin-mant">Aún no hay cotizaciones. Agrega la primera arriba.</p>'; return; }
      cont.innerHTML = '<table class="usuarios"><thead><tr><th>Auto</th><th>Años / motor</th><th>Cotización</th><th>Precio</th><th></th></tr></thead><tbody>' + lista.map(function (c) {
        var anios = (c.anio_desde || c.anio_hasta) ? ((c.anio_desde || '…') + '–' + (c.anio_hasta || '…')) : 'Todos los años';
        return '<tr' + (c.activo ? '' : ' style="opacity:.5"') + '><td><strong>' + escapeHtml(c.marca) + ' ' + escapeHtml(c.modelo) + '</strong>' + (c.tiene_foto ? ' 📷' : '') + '</td>' +
          '<td>' + anios + (c.motor ? ' · ' + escapeHtml(c.motor) : '') + (c.combustible ? ' · ' + escapeHtml(c.combustible) : '') + '</td>' +
          '<td>' + escapeHtml(c.titulo) + (c.activo ? '' : ' <span class="badge-inactivo">Oculta</span>') + '</td>' +
          '<td>' + pesos(c.precio) + '</td>' +
          '<td><button class="btn-texto" data-cot-edit="' + c.id + '">Editar</button><button class="btn-texto" data-cot-del="' + c.id + '">Borrar</button></td></tr>';
      }).join('') + '</tbody></table>';
    }).catch(function (e) { cont.innerHTML = '<p class="sin-mant">' + escapeHtml(e.message || 'No se pudieron cargar.') + '</p>'; });
  }
  document.getElementById('cot-foto').addEventListener('change', function () {
    var f = this.files && this.files[0];
    if (!f) return;
    redimensionarFoto(f, function (data) { cotFoto = data; cotQuitarFoto = false; pintarPrevFoto(data); });
  });
  document.getElementById('cot-cancelar').onclick = limpiarFormCot;
  document.getElementById('cot-guardar').onclick = function () {
    var body = {
      marca: document.getElementById('cot-marca').value, modelo: document.getElementById('cot-modelo').value,
      motor: document.getElementById('cot-motor').value, anio_desde: document.getElementById('cot-desde').value, anio_hasta: document.getElementById('cot-hasta').value,
      combustible: document.getElementById('cot-comb').value, titulo: document.getElementById('cot-titulo').value, precio: document.getElementById('cot-precio').value,
      trabajos: document.getElementById('cot-trabajos').value, activo: document.getElementById('cot-activo').checked,
      foto: cotFoto, quitar_foto: cotQuitarFoto,
    };
    var req = cotEditando ? api('/cotizaciones/' + cotEditando, { method: 'PUT', body: body }) : api('/cotizaciones', { method: 'POST', body: body });
    req.then(function () { avisar('Cotización guardada. Ya se muestra en la web.'); limpiarFormCot(); cargarCotizaciones(); })
      .catch(function (e) { avisar(e.message || 'No se pudo guardar.', true); });
  };
  document.getElementById('cot-lista').addEventListener('click', function (ev) {
    var ed = ev.target.closest('[data-cot-edit]'), del = ev.target.closest('[data-cot-del]');
    if (ed) {
      api('/cotizaciones/' + ed.getAttribute('data-cot-edit')).then(function (c) {
        cotEditando = c.id; cotFoto = null; cotQuitarFoto = false;
        document.getElementById('cot-marca').value = c.marca || ''; document.getElementById('cot-modelo').value = c.modelo || '';
        document.getElementById('cot-motor').value = c.motor || ''; document.getElementById('cot-desde').value = c.anio_desde || ''; document.getElementById('cot-hasta').value = c.anio_hasta || '';
        document.getElementById('cot-comb').value = c.combustible || ''; document.getElementById('cot-titulo').value = c.titulo || '';
        document.getElementById('cot-precio').value = c.precio || ''; document.getElementById('cot-trabajos').value = c.trabajos || '';
        document.getElementById('cot-activo').checked = !!c.activo;
        document.getElementById('cot-form-titulo').textContent = 'Editando cotización';
        document.getElementById('cot-cancelar').hidden = false; pintarPrevFoto(c.foto || '');
        document.getElementById('cot-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
      }).catch(function (e) { avisar(e.message || 'No se pudo cargar.', true); });
    } else if (del) {
      if (!confirm('¿Borrar esta cotización? Dejará de aparecer en la web.')) return;
      api('/cotizaciones/' + del.getAttribute('data-cot-del'), { method: 'DELETE' }).then(function () { avisar('Cotización borrada.'); cargarCotizaciones(); })
        .catch(function (e) { avisar(e.message || 'No se pudo borrar.', true); });
    }
  });

  // ---------- Leads: solicitudes de cotización que llegan desde la web ----------
  // ---------- Pendientes y lista de compras (16-dic-2026) ----------
  var pendCat = 'Piezas por cotizar';
  function itemPendienteHtml(p) {
    var cuando = p.creado_en ? new Date(p.creado_en).toLocaleDateString('es-CL', { day: 'numeric', month: 'short' }) : '';
    return '<div class="pend-item' + (p.hecho ? ' hecho' : '') + '" data-id="' + p.id + '">' +
      '<button type="button" class="pend-check" data-pend-toggle="' + p.id + '" data-hecho="' + (p.hecho ? '1' : '0') + '" aria-label="' + (p.hecho ? 'Desmarcar' : 'Marcar como hecho') + '">' + (p.hecho ? '✓' : '') + '</button>' +
      '<div class="pend-cuerpo"><div class="pend-texto">' + escapeHtml(p.texto) + '</div>' +
        '<div class="pend-meta">' +
          (p.patente ? '<span class="pend-pat">' + escapeHtml(p.patente) + '</span>' : '') +
          (p.categoria ? '<span>' + escapeHtml(p.categoria) + '</span>' : '') +
          (cuando ? '<span>' + cuando + (p.creado_por ? ' · ' + escapeHtml(p.creado_por) : '') + '</span>' : '') +
        '</div></div>' +
      '<button type="button" class="btn-texto pend-del" data-pend-del="' + p.id + '" aria-label="Borrar">✕</button>' +
    '</div>';
  }
  function cargarPendientes() {
    api('/pendientes').then(function (lista) {
      var pend = lista.filter(function (p) { return p.tipo === 'pendiente'; });
      var comp = lista.filter(function (p) { return p.tipo === 'compra'; });
      document.getElementById('pend-lista').innerHTML = pend.length ? pend.map(itemPendienteHtml).join('') : '<p class="sin-mant">No hay pendientes. 🎉</p>';
      document.getElementById('compra-lista').innerHTML = comp.length ? comp.map(itemPendienteHtml).join('') : '<p class="sin-mant">La lista de compras está vacía.</p>';
      document.getElementById('compra-limpiar').hidden = !comp.some(function (p) { return p.hecho; });
    }).catch(function (e) { avisar(e.message || 'No se pudieron cargar los pendientes.', true); });
  }
  (function ligarPendientes() {
    var wrap = document.getElementById('vista-pendientes');
    document.getElementById('pend-cats').addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-cat]'); if (!b) return;
      pendCat = b.getAttribute('data-cat');
      Array.prototype.forEach.call(this.querySelectorAll('.chip-filtro'), function (x) { x.classList.toggle('activo', x === b); });
    });
    function agregar(body, limpiar) {
      return api('/pendientes', { method: 'POST', body: body }).then(function () { limpiar(); cargarPendientes(); })
        .catch(function (e) { avisar(e.message || 'No se pudo guardar.', true); });
    }
    document.getElementById('pend-agregar').onclick = function () {
      var t = document.getElementById('pend-texto');
      if (!t.value.trim()) { avisar('Escribe qué hay que hacer.', true); return; }
      agregar({ tipo: 'pendiente', texto: t.value, categoria: pendCat, patente: document.getElementById('pend-patente').value }, function () { t.value = ''; });
    };
    document.getElementById('pend-texto').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); document.getElementById('pend-agregar').click(); } });
    document.getElementById('compra-agregar').onclick = function () {
      var t = document.getElementById('compra-texto');
      if (!t.value.trim()) { avisar('Escribe qué hay que comprar.', true); return; }
      agregar({ tipo: 'compra', texto: t.value }, function () { t.value = ''; });
    };
    document.getElementById('compra-limpiar').onclick = function () {
      api('/pendientes/hechos?tipo=compra', { method: 'DELETE' }).then(cargarPendientes).catch(function (e) { avisar(e.message || 'No se pudo limpiar.', true); });
    };
    wrap.addEventListener('click', function (ev) {
      var tg = ev.target.closest('[data-pend-toggle]');
      if (tg) {
        var item = tg.closest('.pend-item'); var ahora = tg.getAttribute('data-hecho') !== '1';
        // respuesta visual al tiro; si falla se vuelve a cargar
        item.classList.toggle('hecho', ahora); tg.textContent = ahora ? '✓' : ''; tg.setAttribute('data-hecho', ahora ? '1' : '0');
        api('/pendientes/' + tg.getAttribute('data-pend-toggle'), { method: 'PATCH', body: { hecho: ahora } })
          .then(function () { var comp = document.getElementById('compra-lista'); document.getElementById('compra-limpiar').hidden = !comp.querySelector('.pend-item.hecho'); })
          .catch(function (e) { avisar(e.message || 'No se pudo guardar.', true); cargarPendientes(); });
        return;
      }
      var del = ev.target.closest('[data-pend-del]');
      if (del) {
        if (del.getAttribute('data-confirmar') !== '1') {
          del.setAttribute('data-confirmar', '1'); del.textContent = '¿Borrar?';
          clearTimeout(del._t); del._t = setTimeout(function () { del.removeAttribute('data-confirmar'); del.textContent = '✕'; }, 3000);
          return;
        }
        api('/pendientes/' + del.getAttribute('data-pend-del'), { method: 'DELETE' }).then(cargarPendientes)
          .catch(function (e) { avisar(e.message || 'No se pudo borrar.', true); });
      }
    });
  })();

  var leadsFiltro = 'abiertos';
  var leadsTimer = null;
  function iniciarBadgeLeads() {
    actualizarBadgeLeads();
    if (leadsTimer) clearInterval(leadsTimer);
    leadsTimer = setInterval(function () { if (usuarioActual) actualizarBadgeLeads(); }, 90000);
  }
  function actualizarBadgeLeads() {
    var btn = document.getElementById('btn-leads');
    if (!btn || btn.hidden) return;
    api('/leads/nuevos').then(function (r) {
      var b = document.getElementById('leads-badge');
      b.textContent = r.n; b.hidden = !r.n;
    }).catch(function () {});
  }
  function hace(iso) {
    var min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    if (min < 1) return 'recién';
    if (min < 60) return 'hace ' + min + ' min';
    if (min < 1440) return 'hace ' + Math.round(min / 60) + ' h';
    return 'hace ' + Math.round(min / 1440) + ' d';
  }
  function mensajeWhatsappLead(l) {
    var primer = String(l.nombre || '').split(' ')[0];
    var auto = [l.marca, l.modelo, l.anio].filter(Boolean).join(' ');
    return 'Hola ' + primer + ', te escribimos de Nacar Automotriz. Recibimos tu solicitud de cotización' +
      (l.servicios ? ' de ' + String(l.servicios).toLowerCase() : '') +
      (auto ? ' para tu ' + auto : '') + (l.kilometraje ? ' (' + l.kilometraje + ' km)' : '') +
      '. Con gusto te la enviamos. ¿Quieres que además te agendemos una hora?';
  }
  var leadsCache = {};
  function citaLeadHtml(l) {
    if (!l.cita_ref) return '';
    var f = new Date(String(l.cita_fecha).slice(0, 10) + 'T12:00:00');
    var dias = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
    var cuando = dias[f.getDay()] + ' ' + f.getDate() + '/' + (f.getMonth() + 1) + ', ' + horaCorta(l.cita_hora) + ' hrs';
    var estado = l.cita_no_show ? '✗ El cliente no llegó.' : (l.cita_respuesta === 'no' ? '✗ Respondió que NO puede en ese horario.' : (l.cita_confirmada ? '✓ El cliente confirmó su hora.' : 'Sin confirmar todavía.'));
    return '<div class="lead-cita"><div><strong>Hora agendada:</strong> ' + escapeHtml(cuando) + '</div><div class="lead-det">' + estado + '</div>' +
      '<div class="lead-acciones"><button class="btn btn-primario" type="button" data-lead-confirmar="' + l.id + '">Confirmar hora por WhatsApp</button>' +
      '<button class="btn btn-secundario' + (l.cita_confirmada ? ' activo' : '') + '" type="button" data-lead-marcar="' + l.id + '" data-cita="' + l.cita_ref + '" data-valor="' + (l.cita_confirmada ? '0' : '1') + '">' + (l.cita_confirmada ? 'Quitar confirmación' : 'Marcar confirmada') + '</button></div></div>';
  }
  function cargarLeads() {
    var cont = document.getElementById('leads-lista');
    api('/leads?estado=' + (leadsFiltro === 'todos' ? '' : leadsFiltro)).then(function (lista) {
      actualizarBadgeLeads();
      leadsCache = {};
      lista.forEach(function (l) { leadsCache[l.id] = l; });
      if (!lista.length) { cont.innerHTML = '<p class="sin-mant">' + (leadsFiltro === 'abiertos' ? 'No hay leads por atender.' : 'No hay leads en esta lista.') + '</p>'; return; }
      cont.innerHTML = lista.map(function (l) {
        var auto = [l.marca, l.modelo, l.anio].filter(Boolean).join(' ') || 'Auto sin indicar';
        var motorTxt = [l.motor, l.combustible].filter(Boolean).join(' · ');
        var ya = l.vehiculo_id ? '<span class="lead-etiqueta">' + (l.vehiculo_creado ? 'Ingresado al CRM' : 'Auto ya registrado') + '</span>' : '';
        var otroDueno = l.vehiculo_id && !l.vehiculo_creado && l.v_cliente && String(l.v_cliente).trim().toLowerCase() !== String(l.nombre).trim().toLowerCase()
          ? '<div class="lead-det">Ojo: esa patente ya estaba registrada a nombre de ' + escapeHtml(l.v_cliente) + '.</div>' : '';
        var estados = [['nuevo', 'Nuevo'], ['contactado', 'Contactado'], ['agendado', 'Agendado'], ['perdido', 'Perdido']];
        return '<div class="lead-card ' + (l.estado === 'nuevo' ? 'nuevo' : '') + '" data-id="' + l.id + '">' +
          '<div class="lead-cab"><span class="lead-nombre">' + escapeHtml(l.nombre) + ya + '</span><span class="lead-cuando">' + hace(l.creado_en) + (l.atendido_por_nombre ? ' · ' + escapeHtml(l.atendido_por_nombre) : '') + '</span></div>' +
          (l.servicios ? '<div class="lead-servicio">Servicio: ' + escapeHtml(l.servicios) + '</div>' : '') +
          '<div class="lead-auto">' + escapeHtml(auto) + '</div>' +
          '<div class="lead-det">' + (motorTxt ? 'Motor ' + escapeHtml(motorTxt) + ' · ' : '') + (l.kilometraje ? escapeHtml(l.kilometraje) + ' km' : '') + (l.patente ? (l.kilometraje ? ' · ' : '') + 'Patente ' + escapeHtml(l.patente) : '') + '</div>' +
          (l.mensaje ? '<div class="lead-det">“' + escapeHtml(l.mensaje) + '”</div>' : '') +
          '<div class="lead-det">Tel: ' + escapeHtml(l.telefono) + (l.correo ? ' · ' + escapeHtml(l.correo) : '') + '</div>' + otroDueno +
          citaLeadHtml(l) +
          '<div class="lead-acciones">' +
            '<a class="btn btn-primario" data-lead-wa="' + l.id + '" target="_blank" rel="noopener" href="https://wa.me/' + numeroWhatsapp(l.telefono) + '?text=' + encodeURIComponent(mensajeWhatsappLead(l)) + '">Escribir por WhatsApp</a>' +
            '<a class="btn btn-secundario" href="tel:+' + numeroWhatsapp(l.telefono) + '">Llamar</a>' +
            (puedeEditarAgenda() && l.estado !== 'agendado' && l.estado !== 'perdido' ? '<button class="btn btn-primario" type="button" data-lead-agendar="' + l.id + '">Agendar hora</button>' : '') +
            (l.patente && l.vehiculo_id ? '<button class="btn btn-secundario" type="button" data-lead-ver="' + escapeHtml(l.patente) + '">Ver en Vehículos</button>' : '') +
            '<select data-lead-estado="' + l.id + '">' + estados.map(function (e) { return '<option value="' + e[0] + '"' + (e[0] === l.estado ? ' selected' : '') + '>' + e[1] + '</option>'; }).join('') + '</select>' +
            (usuarioActual && usuarioActual.rol === 'admin' ? '<button class="btn btn-secundario" type="button" data-lead-borrar="' + l.id + '">Borrar</button>' : '') +
          '</div>' +
          '<input class="lead-nota" type="text" maxlength="500" placeholder="Nota (ej. le pasé el valor, quedó de confirmar)" data-lead-nota="' + l.id + '" value="' + escapeHtml(l.nota || '') + '" />' +
        '</div>';
      }).join('');
    }).catch(function (e) { cont.innerHTML = '<p class="sin-mant">' + escapeHtml(e.message || 'No se pudieron cargar los leads.') + '</p>'; });
  }
  document.getElementById('leads-filtros').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-f]');
    if (!b) return;
    leadsFiltro = b.getAttribute('data-f');
    Array.prototype.forEach.call(this.querySelectorAll('.chip-filtro'), function (x) { x.classList.toggle('activo', x === b); });
    cargarLeads();
  });
  document.getElementById('leads-lista').addEventListener('click', function (ev) {
    var borrar = ev.target.closest('[data-lead-borrar]');
    if (borrar) {
      var lb = leadsCache[borrar.getAttribute('data-lead-borrar')];
      if (!window.confirm('¿Borrar el lead de ' + (lb ? lb.nombre : 'este cliente') + '? No se puede deshacer. El auto y el cliente quedan en el CRM.')) return;
      api('/leads/' + borrar.getAttribute('data-lead-borrar'), { method: 'DELETE' })
        .then(function () { cargarLeads(); }).catch(function (e) { avisar(e.message || 'No se pudo borrar el lead.', true); });
      return;
    }
    var ver = ev.target.closest('[data-lead-ver]');
    if (ver) {
      mostrarVista('vehiculos');
      var inp = document.getElementById('buscar');
      inp.value = ver.getAttribute('data-lead-ver');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    var conf = ev.target.closest('[data-lead-confirmar]');
    if (conf) {
      var lid = conf.getAttribute('data-lead-confirmar'), ld = leadsCache[lid];
      if (!ld || !ld.cita_ref) return;
      var ventana = window.open('', '_blank'); // se abre ya, para que el navegador no bloquee el WhatsApp
      api('/leads/' + lid + '/vincular', { method: 'POST' }).then(function () { return api('/citas/' + ld.cita_ref); }).then(function (c) {
        if (!c.cliente_nombre) c.cliente_nombre = ld.nombre;
        var num = numeroWhatsapp(c.cliente_telefono || ld.telefono);
        var url = 'https://wa.me/' + num + '?text=' + encodeURIComponent(mensajeWhatsappCita(c));
        if (ventana) ventana.location = url; else window.location = url;
        cargarLeads();
      }).catch(function (e) { if (ventana) ventana.close(); avisar(e.message || 'No se pudo preparar el mensaje.', true); });
      return;
    }
    var marc = ev.target.closest('[data-lead-marcar]');
    if (marc) {
      var nuevo = marc.getAttribute('data-valor') === '1';
      api('/citas/' + marc.getAttribute('data-cita') + '/confirmacion', { method: 'PATCH', body: { confirmada: nuevo } })
        .then(function () { cargarLeads(); if (typeof cargarCalendarioSemana === 'function') cargarCalendarioSemana(); })
        .catch(function (e) { avisar(e.message || 'No se pudo guardar.', true); });
      return;
    }
    var ag = ev.target.closest('[data-lead-agendar]');
    if (ag) {
      var lead = leadsCache[ag.getAttribute('data-lead-agendar')];
      if (!lead) return;
      var detalle = [lead.marca, lead.modelo, lead.anio].filter(Boolean).join(' ') + (lead.motor ? ' motor ' + lead.motor : '');
      abrirModalCita('nueva', { patente: lead.patente || '', nota: 'Lead web: ' + lead.nombre + (detalle ? ' — ' + detalle : '') + (lead.mensaje ? '. ' + lead.mensaje : ''), leadId: lead.id });
      if (lead.patente) buscarPatenteCitaAuto(String(lead.patente).toUpperCase());
      return;
    }
    var wa = ev.target.closest('[data-lead-wa]');
    if (!wa) return;
    // Al escribirle, el lead pasa a "Contactado" (si estaba nuevo). El enlace de WhatsApp se abre igual.
    var card = wa.closest('.lead-card');
    if (card && card.classList.contains('nuevo')) {
      api('/leads/' + wa.getAttribute('data-lead-wa'), { method: 'PATCH', body: { estado: 'contactado' } })
        .then(function () { setTimeout(cargarLeads, 400); }).catch(function () {});
    }
  });
  document.getElementById('leads-lista').addEventListener('change', function (ev) {
    var sel = ev.target.closest('[data-lead-estado]');
    var nota = ev.target.closest('[data-lead-nota]');
    if (sel) {
      api('/leads/' + sel.getAttribute('data-lead-estado'), { method: 'PATCH', body: { estado: sel.value } })
        .then(function () { cargarLeads(); }).catch(function (e) { avisar(e.message || 'No se pudo actualizar.', true); });
    } else if (nota) {
      api('/leads/' + nota.getAttribute('data-lead-nota'), { method: 'PATCH', body: { nota: nota.value } })
        .catch(function (e) { avisar(e.message || 'No se pudo guardar la nota.', true); });
    }
  });

  function intentarLogin() {
    var correo = document.getElementById('login-correo').value.trim();
    var password = document.getElementById('login-password').value;
    if (!correo || !password) { avisarLogin('Escribe tu correo y tu contraseña.'); return; }
    api('/auth/login', { method: 'POST', body: { correo: correo, password: password, recordar: document.getElementById('login-recordar').checked } })
      .then(function (u) { mostrarApp(u); })
      .catch(function (e) { avisarLogin(e.message || 'No se pudo iniciar sesión.'); });
  }

  document.getElementById('btn-login').onclick = intentarLogin;
  document.getElementById('login-password').addEventListener('keydown', function (e) { if (e.key === 'Enter') intentarLogin(); });

  document.getElementById('btn-logout').onclick = function () {
    api('/auth/logout', { method: 'POST' }).finally(mostrarLogin);
  };

  // ---------- Vehículos ----------
  // ---- Mantenciones por registrar (autos que vinieron a mantención y aún no se registran) ----
  var pendientesMant = [];
  function cargarPendientesMant() {
    return api('/vehiculos/pendientes-mantencion').then(function (lista) {
      pendientesMant = Array.isArray(lista) ? lista : [];
      var btn = document.getElementById('btn-vehiculos');
      var n = pendientesMant.length;
      btn.innerHTML = 'Vehículos' + (n ? '<span class="tab-pend" title="Mantenciones por registrar">⏳ ' + n + '</span>' : '');
      var caja = document.getElementById('mant-pendientes');
      if (!n) { caja.hidden = true; caja.innerHTML = ''; return; }
      caja.hidden = false;
      caja.innerHTML = '<h3>⏳ Mantenciones por registrar (' + n + ')</h3>' +
        '<p>Estos autos vinieron a mantención. Registra el aceite y los filtros con sus códigos.</p>' +
        pendientesMant.map(function (p) {
          return '<button type="button" class="mant-pend-fila" data-pend-veh="' + p.vehiculo_id + '"><strong>' + escapeHtml(p.patente) + '</strong>' +
            '<span style="flex:1;min-width:0">' + escapeHtml([p.marca, p.modelo].filter(Boolean).join(' ')) + '</span>' +
            '<span class="pend-chip">⏳ ' + escapeHtml(p.dia) + (p.entregado ? '' : ' · en taller') + '</span></button>';
        }).join('');
      caja.querySelectorAll('[data-pend-veh]').forEach(function (b) {
        b.onclick = function () {
          var id = Number(b.getAttribute('data-pend-veh'));
          document.getElementById('buscar').value = '';
          abiertoId = null;
          cargarVehiculos().then(function () {
            var el = document.getElementById('vcard-' + id);
            if (el) { toggleVehiculo(id); el.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
          });
        };
      });
    }).catch(function () {});
  }

  // ---- Autos terminados que esperan entrega (aviso para Andy / quien recibe a los clientes) ----
  function cargarAvisoEntregas() {
    // El aviso de autos pendientes de entrega es solo para administradores y quien recibe a los clientes (Andy), no para los mecánicos.
    if (!puedeVerSimulador()) return;
    return api('/bahias').then(function (lista) {
      var autos = [];
      (Array.isArray(lista) ? lista : []).forEach(function (b) { if (b.tipo === 'entrega') autos = autos.concat(b.autos || []); });
      var n = autos.length;
      ['btn-agenda', 'btn-taller'].forEach(function (id) {
        var btn = document.getElementById(id);
        if (!btn) return;
        var base = id === 'btn-agenda' ? 'Agenda' : 'Taller';
        btn.innerHTML = base + (n ? '<span class="tab-pend" title="Autos pendientes de entrega">📦 ' + n + '</span>' : '');
      });
      var caja = document.getElementById('entrega-pendientes');
      if (!caja) return;
      if (!n) { caja.hidden = true; caja.innerHTML = ''; return; }
      caja.hidden = false;
      caja.innerHTML = '<h3>📦 Pendientes de entrega (' + n + ')</h3>' +
        '<p>Estos autos ya están terminados y salieron del elevador. Avisa al cliente para que los retire.</p>' +
        autos.map(function (a) {
          return '<button type="button" class="mant-pend-fila" data-entrega-cita="' + a.cita_id + '"><strong>' + escapeHtml(a.patente) + '</strong>' +
            '<span style="flex:1;min-width:0">' + escapeHtml([a.marca, a.modelo].filter(Boolean).join(' ')) + (a.cliente_nombre ? ' · ' + escapeHtml(a.cliente_nombre) : '') + '</span>' +
            '<span class="pend-chip">📦 ' + escapeHtml(tiempoEspera(a.en_espera_desde || a.listo_en || a.ingresado_en)) + '</span></button>';
        }).join('');
      caja.querySelectorAll('[data-entrega-cita]').forEach(function (b) {
        b.onclick = function () { abrirOrdenTrabajo(Number(b.getAttribute('data-entrega-cita'))); };
      });
    }).catch(function () {});
  }
  setInterval(function () { if (usuarioActual && !document.hidden) cargarAvisoEntregas(); }, 60000);

  function cargarVehiculos() {
    cargarPendientesMant();
    var q = document.getElementById('buscar').value.trim();
    return api('/vehiculos' + (q ? '?q=' + encodeURIComponent(q) : ''))
      .then(function (lista) { renderLista(lista); })
      .catch(function (e) { avisar(e.message || 'No se pudo cargar la lista.', true); });
  }

  document.getElementById('buscar').addEventListener('input', function () {
    clearTimeout(timerBuscar);
    timerBuscar = setTimeout(cargarVehiculos, 300);
  });

  function renderLista(vehiculos) {
    var lista = document.getElementById('lista-vehiculos');
    var vacio = document.getElementById('vacio');
    if (!vehiculos.length) {
      lista.innerHTML = '';
      vacio.hidden = false;
      return;
    }
    vacio.hidden = true;
    lista.innerHTML = vehiculos.map(renderVehiculoColapsado).join('');
    vehiculos.forEach(function (v) {
      var el = document.getElementById('vcard-' + v.id);
      el.querySelector('.vcard-top').onclick = function () { toggleVehiculo(v.id); };
    });
    if (abiertoId && detalleCache[abiertoId]) {
      var elAbierto = document.getElementById('vcard-' + abiertoId);
      if (elAbierto) elAbierto.classList.add('abierta');
      pintarDetalle(abiertoId);
    }
  }

  function renderVehiculoColapsado(v) {
    var combustibleTxt = v.combustible === 'diesel' ? 'Petróleo' : 'Bencina';
    return '<article class="vcard" id="vcard-' + v.id + '">' +
      '<div class="vcard-top">' +
        '<div class="patente-badge">' + escapeHtml(v.patente) + '</div>' +
        '<div class="vcard-info">' +
          '<div class="vcard-modelo">' + escapeHtml(v.marca) + ' ' + escapeHtml(v.modelo) + (v.anio ? ' · ' + escapeHtml(v.anio) : '') + ' · ' + combustibleTxt + '</div>' +
          '<div class="vcard-cliente">' + escapeHtml(v.cliente_nombre || '') + (v.cliente_correo ? ' · ' + escapeHtml(v.cliente_correo) : '') + '</div>' +
          (v.mantencion_pendiente ? '<div style="margin-top:4px"><span class="pend-chip">⏳ Mantención por registrar · ' + escapeHtml(v.pendiente_dia || '') + '</span></div>' : '') +
        '</div>' +
        (v.mantenciones_count === undefined ? '' : '<div class="vcard-count">' + v.mantenciones_count + ' mantención' + (v.mantenciones_count === 1 ? '' : 'es') + '</div>') +
      '</div>' +
      '<div class="vcard-detalle" id="vcard-detalle-' + v.id + '"></div>' +
    '</article>';
  }

  function toggleVehiculo(id) {
    var el = document.getElementById('vcard-' + id);
    if (abiertoId === id) {
      el.classList.remove('abierta');
      abiertoId = null;
      return;
    }
    if (abiertoId) {
      var prev = document.getElementById('vcard-' + abiertoId);
      if (prev) prev.classList.remove('abierta');
    }
    abiertoId = id;
    el.classList.add('abierta');
    if (detalleCache[id]) {
      pintarDetalle(id);
    } else {
      api('/vehiculos/' + id).then(function (data) {
        detalleCache[id] = data;
        pintarDetalle(id);
      }).catch(function (e) { avisar(e.message || 'No se pudo cargar el detalle.', true); });
    }
  }

  // Detalle completo de una visita, dentro de Vehículos (trabajos, frenos, niveles, estado, comentarios, fotos, horas).
  var visitaDetalleCache = {};
  function alternarVisitaTodo(vehId, citaId, btn) {
    var caja = document.getElementById('visita-todo-' + citaId);
    if (!caja) return;
    if (!caja.hidden) { caja.hidden = true; btn.textContent = 'Ver todo ▾'; return; }
    caja.hidden = false; btn.textContent = 'Ocultar ▴';
    if (visitaDetalleCache[citaId]) { caja.innerHTML = visitaDetalleCache[citaId]; return; }
    caja.innerHTML = '<p class="sin-mant">Cargando…</p>';
    var visita = ((detalleCache[vehId] || {}).visitas || []).filter(function (x) { return x.id === citaId; })[0] || {};
    Promise.all([api('/citas/' + citaId), api('/citas/' + citaId + '/comentarios').catch(function () { return []; })]).then(function (r) {
      var html = htmlVisitaCompleta(visita, estadoDesdeCita(r[0]), r[1] || []);
      visitaDetalleCache[citaId] = html;
      caja.innerHTML = html;
    }).catch(function (e) { caja.innerHTML = '<p class="sin-mant">' + escapeHtml(e.message || 'No se pudo cargar la visita.') + '</p>'; });
  }
  function htmlVisitaCompleta(x, b, comentarios) {
    function fh(iso) { return iso ? fechaHoraEspera(iso) : ''; }
    var h = '';
    var horas = [];
    if (x.ingresado_en) horas.push('Entró ' + fh(x.ingresado_en) + (x.bahia ? ' (' + escapeHtml(x.bahia) + ')' : ''));
    if (x.listo_en) horas.push('Listo ' + fh(x.listo_en));
    if (x.salida_en) horas.push('Entregado ' + fh(x.salida_en));
    if (horas.length || x.mecanico) h += '<div class="vt-fila"><b>Horas</b>' + horas.join(' · ') + (x.mecanico ? ' · lo tomó ' + escapeHtml(x.mecanico) : '') + '</div>';
    var tareas = b.tareas || [];
    if (tareas.length) {
      h += '<div class="vt-fila"><b>Trabajos</b><ul class="vt-lista">' + tareas.map(function (t) {
        var ok = t && t.estado === 'realizado', no = t && t.estado === 'no_realizado';
        var det = t && detalleTarea(t);
        return '<li>' + (ok ? '✅ ' : no ? '❌ ' : '▫️ ') + escapeHtml(t && t.nombre ? t.nombre : String(t)) +
          (no ? ' — no se pudo: ' + escapeHtml(t.motivo || 'sin motivo') : '') + (det ? '<small>' + escapeHtml(det) + '</small>' : '') +
          (t && t.diagnostico ? '<small>📝 ' + escapeHtml(t.diagnostico) + '</small>' : '') + '</li>';
      }).join('') + '</ul></div>';
    }
    var fr = [];
    function pct(nombre, v, extra) { if (v !== '' && v !== null && v !== undefined) fr.push(nombre + ' ' + escapeHtml(String(v)) + '%' + (extra || '')); }
    pct('Pastillas delanteras', b.pastillasDel, (b.pastillasDelReemplazar ? ' · reemplazar' : '') + (b.pastillasDelSensor ? ' · sensor' : ''));
    pct(b.pastillasTraTipo === 'tambor' ? 'Balatas traseras' : 'Pastillas traseras', b.pastillasTra, (b.pastillasTraReemplazar ? ' · reemplazar' : '') + (b.pastillasTraSensor ? ' · sensor' : ''));
    pct('Discos delanteros', b.discosDel, b.discosDelRectificar ? ' · rectificar' : '');
    pct(b.pastillasTraTipo === 'tambor' ? 'Tambores traseros' : 'Discos traseros', b.discosTra, b.discosTraRectificar ? ' · rectificar' : '');
    if (b.discosDelMm) fr.push('Disco delantero medido ' + escapeHtml(b.discosDelMm) + ' mm' + (b.discosDelMin ? ' (mín. ' + escapeHtml(b.discosDelMin) + ')' : ''));
    if (b.discosTraMm) fr.push((b.pastillasTraTipo === 'tambor' ? 'Tambor trasero medido ' : 'Disco trasero medido ') + escapeHtml(b.discosTraMm) + ' mm' + (b.discosTraMin ? (b.pastillasTraTipo === 'tambor' ? ' (máx. ' : ' (mín. ') + escapeHtml(b.discosTraMin) + ')' : ''));
    if (fr.length) h += '<div class="vt-fila"><b>Frenos</b><ul class="vt-lista">' + fr.map(function (t) { return '<li>' + t + '</li>'; }).join('') + '</ul></div>';
    if (b.kilometraje) h += '<div class="vt-fila"><b>Kilometraje</b>' + escapeHtml(Number(b.kilometraje) ? Number(b.kilometraje).toLocaleString('es-CL') : b.kilometraje) + ' km</div>';
    if (b.estadoGeneral || b.notaEstado) h += '<div class="vt-fila"><b>Estado del auto</b>' + escapeHtml([b.estadoGeneral, b.notaEstado].filter(Boolean).join(' — ')) + '</div>';
    if (x.nota) h += '<div class="vt-fila"><b>Nota</b>' + escapeHtml(x.nota) + '</div>';
    if (comentarios.length) {
      h += '<div class="vt-fila"><b>Comentarios</b><ul class="vt-lista">' + comentarios.map(function (m) {
        return '<li>' + (m.atrasado ? '⚠️ ' : '') + '<b>' + escapeHtml(m.autor_nombre || '') + '</b> · ' + fh(m.creado_en) + '<small>' + escapeHtml(m.mensaje) + '</small></li>';
      }).join('') + '</ul></div>';
    }
    var fotos = [{ t: 'Tablero al ingresar', f: b.fotoTablero }, { t: 'Disco delantero', f: b.discosDelFoto }, { t: 'Disco trasero', f: b.discosTraFoto }];
    tareas.forEach(function (t) {
      if (t && Array.isArray(t.fotos)) t.fotos.forEach(function (src, n) { fotos.push({ t: (t.nombre || 'Trabajo') + ' — foto ' + (n + 1), f: src }); });
      if (t && t.niveles) NIVELES.forEach(function (p) { var d = t.niveles[p[0]]; if (d && d.foto) fotos.push({ t: p[1].split(' (')[0], f: d.foto }); });
    });
    var conFoto = fotos.filter(function (i) { return i.f; });
    if (conFoto.length) h += '<div class="vt-fila"><b>Fotos</b><div class="vt-fotos">' + conFoto.map(function (i) {
      return '<figure><img src="' + i.f + '" alt="' + escapeHtml(i.t) + '" loading="lazy"><figcaption>' + escapeHtml(i.t) + '</figcaption></figure>';
    }).join('') + '</div></div>';
    return h || '<p class="sin-mant">Esta visita no tiene más datos registrados.</p>';
  }

  function pintarDetalle(id) {
    var cont = document.getElementById('vcard-detalle-' + id);
    if (!cont) return;
    var data = detalleCache[id];
    var v = data.vehiculo;
    var historial = data.historial_oculto
      ? '<p class="sin-mant">El historial de mantenciones lo ve el administrador. Si el auto está en el taller, míralo en la pestaña Taller.</p>'
      : data.mantenciones.length
      ? '<ul class="historial">' + data.mantenciones.map(function (m) { return renderMant(m, v.combustible); }).join('') + '</ul>'
      : '<p class="sin-mant">Sin mantenciones registradas todavía.</p>';

    var esAdminVeh = usuarioActual.rol === 'admin';
    var puedeEditarVeh = esAdminVeh || puedeEditarAgenda();
    var accionesVehiculo = puedeEditarVeh
      ? '<div class="mant-acciones">' +
          '<button class="btn-texto" id="btn-editar-vehiculo-' + id + '" type="button">Editar datos del vehículo</button>' +
          (esAdminVeh ? '<button class="btn-texto" id="btn-eliminar-vehiculo-' + id + '" type="button">Eliminar vehículo</button>' : '') +
        '</div>' +
        '<div id="form-vehiculo-editar-' + id + '" class="panel" style="margin-top:10px" hidden>' + formVehiculoEditHtml(id, v) + '</div>'
      : '';

    var visitasHtml = '';
    if (!data.historial_oculto) {
      var DIAS3 = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
      visitasHtml = '<div class="historial-label" style="margin-top:18px">Historial de visitas al taller</div>' +
        ((data.visitas || []).length
          ? '<ul class="historial">' + data.visitas.map(function (x) {
              var f = String(x.fecha).slice(0, 10).split('-');
              var d = new Date(Number(f[0]), Number(f[1]) - 1, Number(f[2]));
              var trabajos = (x.trabajos || []).filter(Boolean).join(', ') || (x.nota || 'Sin trabajos anotados');
              return '<li class="visita-item"><div class="visita-info"><b>' + DIAS3[d.getDay()] + ' ' + f[2] + '/' + f[1] + '/' + f[0] + '</b>' +
                (x.kilometraje ? ' · ' + escapeHtml(x.kilometraje) + ' km' : '') +
                '<span class="visita-trab">' + escapeHtml(trabajos) + '</span></div>' +
                '<div class="visita-acc"><button type="button" class="btn-texto" data-visita-todo="' + x.id + '">Ver todo ▾</button>' +
                '<button type="button" class="btn-texto" data-visita-informe="' + x.id + '">Informe</button>' +
                '<button type="button" class="btn-texto" data-visita-orden="' + x.id + '">Orden</button></div>' +
                '<div class="visita-todo" id="visita-todo-' + x.id + '" hidden></div></li>';
            }).join('') + '</ul>'
          : '<p class="sin-mant">Este auto aún no tiene visitas al taller.</p>');
    }
    var pendDeEste = pendientesMant.filter(function (p) { return Number(p.vehiculo_id) === Number(id); })[0];
    cont.innerHTML =
      accionesVehiculo +
      (pendDeEste ? '<div class="mant-pend-aviso">⏳ Falta registrar la mantención del ' + escapeHtml(pendDeEste.dia) + ' (aceite y filtros con sus códigos).</div>' : '') +
      '<div class="historial-label">' + (data.historial_oculto ? 'Mantenciones' : 'Historial de mantenciones') + '</div>' +
      historial + visitasHtml +
      '<div style="margin-top:14px">' +
        '<button class="btn btn-secundario" id="btn-toggle-mant-' + id + '" type="button">+ Registrar mantención</button>' +
      '</div>' +
      '<div id="form-mant-' + id + '" class="panel" style="margin-top:12px" hidden>' + formMantHtml(id, v.combustible) + '</div>';

    cont.querySelectorAll('.btn-informe-mant').forEach(function (b) {
      b.onclick = function () {
        var m = data.mantenciones.filter(function (x) { return String(x.id) === b.getAttribute('data-m'); })[0];
        if (m) abrirVisorDoc(construirInformeMantencion(m, v));
      };
    });
    cont.querySelectorAll('[data-visita-todo]').forEach(function (b) {
      b.onclick = function () { alternarVisitaTodo(id, Number(b.getAttribute('data-visita-todo')), b); };
    });
    cont.querySelectorAll('[data-visita-informe]').forEach(function (b) { b.onclick = function () { abrirInformeDeCita(b.getAttribute('data-visita-informe')); }; });
    cont.querySelectorAll('[data-visita-orden]').forEach(function (b) { b.onclick = function () { abrirOrdenTrabajo(b.getAttribute('data-visita-orden')); }; });
    document.getElementById('btn-toggle-mant-' + id).onclick = function () { mostrarFormMant(id); };
    ligarFiltros(id);
    ligarSelectNuevo('m-tecnico-' + id);
    document.getElementById('btn-guardar-mant-' + id).onclick = function () { guardarMantencion(id); };
    document.getElementById('btn-cancelar-mant-' + id).onclick = function () { limpiarFormMant(id); document.getElementById('form-mant-' + id).hidden = true; };

    if (usuarioActual.rol === 'admin') {
      cont.querySelectorAll('.btn-editar-mant').forEach(function (b) {
        b.onclick = function () { editarMantencion(id, Number(b.getAttribute('data-m'))); };
      });
      cont.querySelectorAll('.btn-eliminar-mant').forEach(function (b) {
        b.onclick = function () { eliminarMantencion(id, Number(b.getAttribute('data-m')), b); };
      });
    }
    if (puedeEditarVeh) {
      document.getElementById('btn-editar-vehiculo-' + id).onclick = function () {
        var f = document.getElementById('form-vehiculo-editar-' + id);
        f.hidden = !f.hidden;
        if (!f.hidden) f.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      };
      document.getElementById('btn-guardar-vehiculo-editar-' + id).onclick = function () { guardarVehiculoEditado(id); };
      document.getElementById('btn-cancelar-vehiculo-editar-' + id).onclick = function () {
        document.getElementById('form-vehiculo-editar-' + id).hidden = true;
      };
      var btnEliminarVeh = document.getElementById('btn-eliminar-vehiculo-' + id);
      if (btnEliminarVeh) btnEliminarVeh.onclick = function (e) { eliminarVehiculo(id, e.currentTarget); };
      ligarSelectNuevo('fv-marca-' + id);
      document.getElementById('fv-toggle-dueno-' + id).onclick = function () {
        var el = document.getElementById('fv-dueno-nuevo-' + id);
        el.hidden = !el.hidden;
      };
      document.getElementById('fv-dueno-guardar-' + id).onclick = function () { guardarCambioDueno(id); };
    }
  }

  function formVehiculoEditHtml(vId, v) {
    return (
      '<div class="grid-3">' +
        '<div class="campo"><label>Patente</label><input id="fv-patente-' + vId + '" type="text" value="' + escapeHtml(v.patente) + '" /></div>' +
        '<div class="campo"><label>Marca</label>' +
          '<select id="fv-marca-' + vId + '">' + opcionesSelect(marcasCache, v.marca || '', '+ Agregar marca nueva...') + '</select>' +
          '<input id="fv-marca-nueva-' + vId + '" type="text" placeholder="Nombre de la marca nueva" hidden style="margin-top:6px" />' +
        '</div>' +
        '<div class="campo"><label>Modelo</label><input id="fv-modelo-' + vId + '" type="text" value="' + escapeHtml(v.modelo || '') + '" /></div>' +
      '</div>' +
      '<div class="grid-3">' +
        '<div class="campo"><label>Año</label><input id="fv-anio-' + vId + '" type="text" value="' + escapeHtml(v.anio || '') + '" /></div>' +
        '<div class="campo"><label>Combustible</label><select id="fv-combustible-' + vId + '">' +
          '<option value="bencina"' + (v.combustible !== 'diesel' ? ' selected' : '') + '>Bencina</option>' +
          '<option value="diesel"' + (v.combustible === 'diesel' ? ' selected' : '') + '>Petróleo (diésel)</option>' +
        '</select></div>' +
      '</div>' +
      '<div class="grid-2">' +
        '<div class="campo"><label>Nombre cliente (opcional)</label><input id="fv-cliente-' + vId + '" type="text" value="' + escapeHtml(v.cliente_nombre || '') + '" /></div>' +
        '<div class="campo"><label>Correo</label><input id="fv-correo-' + vId + '" type="email" value="' + escapeHtml(v.cliente_correo || '') + '" /></div>' +
      '</div>' +
      '<div class="campo"><label>WhatsApp</label><input id="fv-telefono-' + vId + '" type="tel" value="' + escapeHtml(v.cliente_telefono || '') + '" /></div>' +
      '<p class="campo-label-suelto" style="margin-top:-4px">Estos dos campos corrigen los datos del cliente actual (ej. arreglar un correo mal tipeado). Si el auto se vendió y ahora es de otra persona, usa "Cambiar dueño" en vez de escribir aquí.</p>' +
      '<button class="btn-texto" id="fv-toggle-dueno-' + vId + '" type="button" style="margin-bottom:8px">Cambiar dueño (se vendió a otra persona)</button>' +
      '<div id="fv-dueno-nuevo-' + vId + '" hidden>' +
        '<div class="grid-2">' +
          '<div class="campo"><label>Nombre del nuevo dueño</label><input id="fv-dueno-nombre-' + vId + '" type="text" placeholder="Juan Pérez" /></div>' +
          '<div class="campo"><label>Correo del nuevo dueño</label><input id="fv-dueno-correo-' + vId + '" type="email" placeholder="juan@correo.com" /></div>' +
        '</div>' +
        '<div class="acciones-form"><button class="btn btn-secundario" id="fv-dueno-guardar-' + vId + '" type="button">Guardar nuevo dueño</button></div>' +
      '</div>' +
      '<div class="acciones-form">' +
        '<button class="btn btn-primario" id="btn-guardar-vehiculo-editar-' + vId + '" type="button">Guardar cambios</button>' +
        '<button class="btn-texto" id="btn-cancelar-vehiculo-editar-' + vId + '" type="button">Cancelar</button>' +
      '</div>'
    );
  }

  // Reasigna el dueño de un vehículo (PUT /vehiculos/:id/cliente) sin tocar nada más del auto —
  // pensado para el caso real "este auto se vendió, ahora es de otra persona" (agregado
  // 14-sep-2026). A diferencia de los campos "Nombre cliente/Correo" de arriba (que corrigen al
  // MISMO cliente si ya tenía uno), esto siempre resuelve un cliente distinto: reusa uno
  // existente si el correo ya está registrado, o crea uno nuevo.
  function guardarCambioDueno(vId) {
    var nombre = document.getElementById('fv-dueno-nombre-' + vId).value.trim();
    var correo = document.getElementById('fv-dueno-correo-' + vId).value.trim();
    if (!nombre && !correo) { avisar('Escribe el nombre o correo del nuevo dueño.', true); return; }
    api('/vehiculos/' + vId + '/cliente', { method: 'PUT', body: { clienteNombre: nombre, clienteCorreo: correo } })
      .then(function () {
        delete detalleCache[vId];
        avisar('Dueño del vehículo actualizado.');
        return api('/vehiculos/' + vId).then(function (data) { detalleCache[vId] = data; pintarDetalle(vId); return cargarVehiculos(); });
      })
      .catch(function (e) { avisar(e.message || 'No se pudo cambiar el dueño.', true); });
  }

  function guardarVehiculoEditado(vId) {
    valorFinalDeSelect('fv-marca-' + vId, 'marcas').then(function (marca) {
      var body = {
        patente: document.getElementById('fv-patente-' + vId).value.trim().toUpperCase(),
        marca: marca,
        modelo: document.getElementById('fv-modelo-' + vId).value.trim(),
        anio: document.getElementById('fv-anio-' + vId).value.trim(),
        combustible: document.getElementById('fv-combustible-' + vId).value,
        clienteNombre: document.getElementById('fv-cliente-' + vId).value.trim(),
        clienteCorreo: document.getElementById('fv-correo-' + vId).value.trim(),
        clienteTelefono: document.getElementById('fv-telefono-' + vId).value.trim(),
      };
      return api('/vehiculos/' + vId, { method: 'PUT', body: body }).then(function () {
        delete detalleCache[vId];
        avisar('Vehículo actualizado.');
        return api('/vehiculos/' + vId).then(function (data) { detalleCache[vId] = data; pintarDetalle(vId); return cargarVehiculos(); });
      });
    }).catch(function (e) { avisar(e.message || 'No se pudo actualizar el vehículo.', true); });
  }

  function eliminarVehiculo(vId, btn) {
    if (btn.getAttribute('data-confirmar') !== '1') {
      btn.setAttribute('data-confirmar', '1');
      btn.textContent = '¿Seguro? Se borra todo su historial. Sí, eliminar';
      clearTimeout(btn._t);
      btn._t = setTimeout(function () { btn.removeAttribute('data-confirmar'); btn.textContent = 'Eliminar vehículo'; }, 4000);
      return;
    }
    api('/vehiculos/' + vId, { method: 'DELETE' }).then(function () {
      delete detalleCache[vId];
      if (abiertoId === vId) abiertoId = null;
      avisar('Vehículo eliminado.');
      cargarVehiculos();
    }).catch(function (e) { avisar(e.message || 'No se pudo eliminar el vehículo.', true); });
  }

  function renderMant(m, combustible, soloLectura) {
    var repuestos = [];
    if (m.filtro_aire) repuestos.push(conCodigo('Filtro aire', m.filtro_aire_codigo));
    if (m.filtro_polen) repuestos.push(conCodigo('Filtro polen', m.filtro_polen_codigo));
    if (m.filtro_aceite) repuestos.push(conCodigo('Filtro aceite', m.filtro_aceite_codigo));
    if (m.filtro_combustible) repuestos.push(conCodigo(labelCombustible(combustible), m.filtro_combustible_codigo));
    if (m.aceite) repuestos.push('Aceite ' + escapeHtml(m.aceite) + (m.litros ? ' (' + escapeHtml(m.litros) + ')' : ''));

    var linea1 = fechaBonita(m.fecha) + (repuestos.length ? ' — ' + repuestos.join(', ') : '');
    var linea2 = [];
    if (m.motor) linea2.push('Motor: ' + escapeHtml(m.motor));
    if (m.km) linea2.push(Number(m.km).toLocaleString('es-CL') + ' km');
    if (m.dueno_nombre) linea2.push('Dueño: ' + escapeHtml(m.dueno_nombre));
    if (m.tecnico) linea2.push('Técnico: ' + escapeHtml(m.tecnico));
    if (m.costo) linea2.push('$' + Number(m.costo).toLocaleString('es-CL'));
    linea2.push('Registrado por ' + escapeHtml(m.creado_por_nombre || '—') + ' el ' + fechaHoraBonita(m.creado_en));
    if (m.editado_en) linea2.push('Editado por ' + escapeHtml(m.editado_por_nombre || '—') + ' el ' + fechaHoraBonita(m.editado_en));

    var acciones = (usuarioActual.rol === 'admin' && !soloLectura)
      ? '<div class="mant-acciones">' +
          '<button class="btn-texto btn-informe-mant" type="button" data-m="' + m.id + '">Ver informe</button>' +
          '<button class="btn-texto btn-editar-mant" type="button" data-m="' + m.id + '">Editar</button>' +
          '<button class="btn-texto btn-eliminar-mant" type="button" data-m="' + m.id + '">Eliminar</button>' +
        '</div>'
      : '';

    return '<li class="mant" id="mant-' + m.id + '">' +
      '<div class="mant-linea1">' + linea1 + '</div>' +
      '<div class="mant-linea2">' + linea2.join(' · ') + '</div>' +
      (m.notas ? '<div class="mant-linea2">' + escapeHtml(m.notas) + '</div>' : '') +
      acciones +
    '</li>';
  }

  function formMantHtml(vId, combustible) {
    var filas = FILTROS.map(function (f) {
      var etiqueta = f.etiqueta || labelCombustible(combustible);
      return '<div class="filtro-row">' +
        '<label class="check-item"><input type="checkbox" class="chk-filtro" data-cod="' + f.cod + '-' + vId + '" id="' + f.chk + '-' + vId + '" /> ' + etiqueta + '</label>' +
        '<input type="text" class="input-codigo" id="' + f.cod + '-' + vId + '" placeholder="Código" disabled />' +
        '<div class="filtro-prev" id="fprev-' + f.chk + '-' + vId + '" hidden></div>' +
      '</div>';
    }).join('');
    return (
      '<div class="grid-3">' +
        '<div class="campo"><label>Fecha</label><input id="m-fecha-' + vId + '" type="date" /></div>' +
        '<div class="campo"><label>Kilometraje</label><input id="m-km-' + vId + '" type="number" placeholder="45000" inputmode="numeric" /></div>' +
        '<div class="campo"><label>Técnico responsable</label>' +
          '<select id="m-tecnico-' + vId + '">' + opcionesSelect(tecnicosCache, '', '+ Agregar técnico nuevo...') + '</select>' +
          '<input id="m-tecnico-nueva-' + vId + '" type="text" placeholder="Nombre del técnico nuevo" hidden style="margin-top:6px" />' +
        '</div>' +
      '</div>' +
      '<p class="campo-label-suelto">Repuestos cambiados</p>' +
      '<div class="filtros-prev-todo" id="fprev-todo-' + vId + '" hidden></div>' +
      '<div class="check-grid">' + filas + '</div>' +
      '<div class="grid-3">' +
        '<div class="campo"><label>Motor</label><input id="m-motor-' + vId + '" type="text" placeholder="1.4T" /></div>' +
        '<div class="campo"><label>Aceite utilizado</label><input id="m-aceite-' + vId + '" type="text" placeholder="5W-30 sintético" /></div>' +
        '<div class="campo"><label>Litros de aceite</label><input id="m-litros-' + vId + '" type="text" placeholder="4 Lt" /></div>' +
      '</div>' +
      '<div class="campo"><label>Costo (CLP, opcional)</label><input id="m-costo-' + vId + '" type="number" placeholder="35000" inputmode="numeric" /></div>' +
      '<div class="campo"><label>Otro trabajo / notas (opcional)</label><input id="m-notas-' + vId + '" type="text" placeholder="Ej: se revisaron pastillas de freno, sin cambio" /></div>' +
      '<div class="acciones-form">' +
        '<button class="btn btn-primario" id="btn-guardar-mant-' + vId + '" type="button">Guardar mantención</button>' +
        '<button class="btn-texto" id="btn-cancelar-mant-' + vId + '" type="button">Cancelar</button>' +
      '</div>'
    );
  }

  function ligarFiltros(vId) {
    FILTROS.forEach(function (f) {
      var chk = document.getElementById(f.chk + '-' + vId);
      var cod = document.getElementById(f.cod + '-' + vId);
      if (!chk || !cod) return;
      chk.onchange = function () {
        cod.disabled = !chk.checked;
        if (chk.checked) cod.focus(); else cod.value = '';
      };
    });
  }

  function limpiarFormMant(vId) {
    var form = document.getElementById('form-mant-' + vId);
    if (!form) return;
    form.removeAttribute('data-editando');
    ['m-fecha-', 'm-km-', 'm-costo-', 'm-motor-', 'm-aceite-', 'm-litros-', 'm-notas-'].forEach(function (pref) {
      var el = document.getElementById(pref + vId);
      if (el) el.value = '';
    });
    var selTec = document.getElementById('m-tecnico-' + vId);
    if (selTec) selTec.innerHTML = opcionesSelect(tecnicosCache, '', '+ Agregar técnico nuevo...');
    var inpTecNueva = document.getElementById('m-tecnico-nueva-' + vId);
    if (inpTecNueva) { inpTecNueva.value = ''; inpTecNueva.hidden = true; }
    FILTROS.forEach(function (f) {
      var chk = document.getElementById(f.chk + '-' + vId);
      var cod = document.getElementById(f.cod + '-' + vId);
      if (chk) chk.checked = false;
      if (cod) { cod.value = ''; cod.disabled = true; }
    });
    var btn = document.getElementById('btn-guardar-mant-' + vId);
    if (btn) btn.textContent = 'Guardar mantención';
  }

  // Filtros de la mantención anterior (16-dic-2026): bajo cada filtro aparece, si ya se le cambió
  // antes ese filtro al auto, un botón con el código usado la última vez para marcarlo con un toque.
  var MAPA_FILTRO_BD = {
    filtroAire: ['filtro_aire', 'filtro_aire_codigo'], filtroPolen: ['filtro_polen', 'filtro_polen_codigo'],
    filtroAceite: ['filtro_aceite', 'filtro_aceite_codigo'], filtroCombustible: ['filtro_combustible', 'filtro_combustible_codigo'],
  };
  function ultimosFiltrosUsados(vId) {
    var data = detalleCache[vId];
    var lista = ((data && data.mantenciones) || []).slice().sort(function (a, b) {
      var fa = String(a.fecha || ''), fb = String(b.fecha || '');
      return fa < fb ? 1 : fa > fb ? -1 : (b.id || 0) - (a.id || 0);
    });
    var res = {};
    FILTROS.forEach(function (f) {
      var par = MAPA_FILTRO_BD[f.campo];
      for (var i = 0; i < lista.length; i++) {
        if (lista[i][par[0]]) { res[f.campo] = { codigo: lista[i][par[1]] || '', fecha: lista[i].fecha ? String(lista[i].fecha).slice(0, 10) : '' }; break; }
      }
    });
    return res;
  }
  function usarFiltroAnterior(vId, f, codigo) {
    var chk = document.getElementById(f.chk + '-' + vId), cod = document.getElementById(f.cod + '-' + vId);
    if (!chk || !cod) return;
    chk.checked = true; cod.disabled = false; cod.value = codigo || '';
  }
  function pintarFiltrosAnteriores(vId) {
    var usados = ultimosFiltrosUsados(vId);
    var hay = false;
    FILTROS.forEach(function (f) {
      var el = document.getElementById('fprev-' + f.chk + '-' + vId);
      if (!el) return;
      var u = usados[f.campo];
      if (!u) { el.hidden = true; el.innerHTML = ''; return; }
      hay = true;
      el.hidden = false;
      var fechaTxt = u.fecha ? u.fecha.split('-').reverse().join('-') : '';
      el.innerHTML = '<button type="button" class="btn-texto filtro-prev-btn" data-fprev="' + f.campo + '">↺ Usar el de la vez anterior' +
        (u.codigo ? ': <b>' + escapeHtml(u.codigo) + '</b>' : ' (sin código)') + (fechaTxt ? ' <small>(' + escapeHtml(fechaTxt) + ')</small>' : '') + '</button>';
      el.querySelector('button').onclick = function () { usarFiltroAnterior(vId, f, u.codigo); };
    });
    var todo = document.getElementById('fprev-todo-' + vId);
    if (todo) {
      if (!hay) { todo.hidden = true; todo.innerHTML = ''; }
      else {
        todo.hidden = false;
        todo.innerHTML = '<button type="button" class="btn-texto filtro-prev-todo-btn">↺ Usar los mismos filtros de la mantención anterior</button>';
        todo.querySelector('button').onclick = function () {
          FILTROS.forEach(function (f) { if (usados[f.campo]) usarFiltroAnterior(vId, f, usados[f.campo].codigo); });
        };
      }
    }
  }

  function mostrarFormMant(vId) {
    limpiarFormMant(vId);
    pintarFiltrosAnteriores(vId);
    var f = document.getElementById('form-mant-' + vId);
    f.hidden = false;
    var d = new Date();
    document.getElementById('m-fecha-' + vId).value = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    f.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function leerFormMant(vId) {
    var b = {
      fecha: document.getElementById('m-fecha-' + vId).value,
      km: document.getElementById('m-km-' + vId).value.trim(),
      costo: document.getElementById('m-costo-' + vId).value.trim(),
      motor: document.getElementById('m-motor-' + vId).value.trim(),
      aceite: document.getElementById('m-aceite-' + vId).value.trim(),
      litros: document.getElementById('m-litros-' + vId).value.trim(),
      notas: document.getElementById('m-notas-' + vId).value.trim(),
    };
    FILTROS.forEach(function (f) {
      b[f.campo] = document.getElementById(f.chk + '-' + vId).checked;
      b[f.campoCod] = document.getElementById(f.cod + '-' + vId).value.trim();
    });
    return b;
  }

  function guardarMantencion(vId) {
    var form = document.getElementById('form-mant-' + vId);
    var editandoAttr = form.getAttribute('data-editando');
    valorFinalDeSelect('m-tecnico-' + vId, 'tecnicos').then(function (tecnico) {
      var body = leerFormMant(vId);
      body.tecnico = tecnico;
      var promesa = editandoAttr !== null
        ? api('/mantenciones/' + editandoAttr, { method: 'PUT', body: body })
        : api('/vehiculos/' + vId + '/mantenciones', { method: 'POST', body: body });

      return promesa.then(function () {
        delete detalleCache[vId];
        avisar(editandoAttr !== null ? 'Mantención corregida.' : 'Mantención guardada.');
        return api('/vehiculos/' + vId).then(function (data) { detalleCache[vId] = data; pintarDetalle(vId); return cargarVehiculos(); });
      });
    }).catch(function (e) {
      avisar(e.message || 'No se pudo guardar.', true);
    });
  }

  function editarMantencion(vId, mId) {
    var data = detalleCache[vId];
    var m = data.mantenciones.find(function (x) { return x.id === mId; });
    if (!m) return;
    mostrarFormMant(vId);
    var form = document.getElementById('form-mant-' + vId);
    form.setAttribute('data-editando', mId);
    document.getElementById('m-fecha-' + vId).value = m.fecha ? String(m.fecha).slice(0, 10) : '';
    document.getElementById('m-km-' + vId).value = m.km || '';
    document.getElementById('m-tecnico-' + vId).innerHTML = opcionesSelect(tecnicosCache, m.tecnico || '', '+ Agregar técnico nuevo...');
    document.getElementById('m-tecnico-nueva-' + vId).hidden = true;
    document.getElementById('m-costo-' + vId).value = m.costo || '';
    document.getElementById('m-motor-' + vId).value = m.motor || '';
    document.getElementById('m-aceite-' + vId).value = m.aceite || '';
    document.getElementById('m-litros-' + vId).value = m.litros || '';
    document.getElementById('m-notas-' + vId).value = m.notas || '';
    var mapaCampos = { filtroAire: 'filtro_aire', filtroPolen: 'filtro_polen', filtroAceite: 'filtro_aceite', filtroCombustible: 'filtro_combustible' };
    var mapaCodigos = { filtroAireCodigo: 'filtro_aire_codigo', filtroPolenCodigo: 'filtro_polen_codigo', filtroAceiteCodigo: 'filtro_aceite_codigo', filtroCombustibleCodigo: 'filtro_combustible_codigo' };
    FILTROS.forEach(function (f) {
      var marcado = !!m[mapaCampos[f.campo]];
      document.getElementById(f.chk + '-' + vId).checked = marcado;
      var cod = document.getElementById(f.cod + '-' + vId);
      cod.disabled = !marcado;
      cod.value = marcado ? (m[mapaCodigos[f.campoCod]] || '') : '';
    });
    document.getElementById('btn-guardar-mant-' + vId).textContent = 'Guardar cambios';
  }

  function eliminarMantencion(vId, mId, btn) {
    if (btn.getAttribute('data-confirmar') !== '1') {
      btn.setAttribute('data-confirmar', '1');
      btn.textContent = '¿Seguro? Sí, eliminar';
      clearTimeout(btn._t);
      btn._t = setTimeout(function () { btn.removeAttribute('data-confirmar'); btn.textContent = 'Eliminar'; }, 3000);
      return;
    }
    api('/mantenciones/' + mId, { method: 'DELETE' }).then(function () {
      delete detalleCache[vId];
      avisar('Mantención eliminada.');
      return api('/vehiculos/' + vId).then(function (data) { detalleCache[vId] = data; pintarDetalle(vId); return cargarVehiculos(); });
    }).catch(function (e) { avisar(e.message || 'No se pudo eliminar.', true); });
  }

  // ---------- Buscador de clientes existentes (para no duplicar clientes) ----------
  // Se pone encima de los campos Nombre/Correo/WhatsApp de un formulario de auto nuevo.
  //  - Buscar y elegir un cliente rellena sus datos y el auto queda ligado a ESE cliente (se manda clienteId).
  //  - Si no se elige ninguno pero lo que se escribe se parece a un cliente existente (mismo teléfono, correo o
  //    nombre), aparece un aviso "¿Es este cliente?" para usarlo en vez de crear uno repetido.
  var buscadoresCliente = {};
  function ligarBuscadorCliente(clave, ids) {
    var elNombre = document.getElementById(ids.nombre), elCorreo = document.getElementById(ids.correo), elTel = document.getElementById(ids.telefono);
    if (!elNombre || !elCorreo || !elTel) return null;
    var campos = [elNombre, elCorreo, elTel];
    var anterior = document.getElementById('cli-bus-' + clave);
    if (anterior) anterior.parentNode.removeChild(anterior);
    var caja = document.createElement('div');
    caja.id = 'cli-bus-' + clave;
    caja.className = 'cli-bus';
    caja.innerHTML =
      '<label for="cli-bus-q-' + clave + '">¿Ya es cliente? Búscalo y se rellenan sus datos</label>' +
      '<input id="cli-bus-q-' + clave + '" type="text" placeholder="Nombre, correo o teléfono del cliente..." autocomplete="off" />' +
      '<div class="cli-bus-res" hidden></div>' +
      '<div class="cli-bus-elegido" hidden></div>' +
      '<div class="cli-bus-aviso" hidden></div>';
    var filaCampos = elNombre.closest('.grid-2') || elNombre.closest('.campo');
    filaCampos.parentNode.insertBefore(caja, filaCampos);
    var q = caja.querySelector('input'), res = caja.querySelector('.cli-bus-res'), elegido = caja.querySelector('.cli-bus-elegido'), aviso = caja.querySelector('.cli-bus-aviso');
    var estado = { clienteId: null }, timer = null, timerAviso = null;
    function autosTxt(c) { return c.vehiculos_count ? ' · ' + c.vehiculos_count + (c.vehiculos_count === 1 ? ' auto' : ' autos') : ''; }
    function filaCliente(c) {
      return '<button type="button" class="cli-bus-fila" data-cli="' + c.id + '"><strong>' + escapeHtml(c.nombre) + '</strong>' +
        '<span>' + escapeHtml([c.telefono, c.correo].filter(Boolean).join(' · ')) + autosTxt(c) + '</span></button>';
    }
    function elegir(c) {
      estado.clienteId = c.id;
      elNombre.value = c.nombre || ''; elCorreo.value = c.correo || ''; elTel.value = c.telefono || '';
      campos.forEach(function (e) { e.disabled = true; });
      res.hidden = true; aviso.hidden = true; q.value = ''; q.hidden = true; caja.querySelector('label').hidden = true;
      elegido.hidden = false;
      elegido.innerHTML = '✔ Cliente existente: <strong>' + escapeHtml(c.nombre) + '</strong>' + escapeHtml(autosTxt(c)) +
        ' · el auto quedará con este mismo cliente. <button type="button" class="btn-texto" data-quitar>Quitar</button>';
      elegido.querySelector('[data-quitar]').onclick = function () { liberar(true); };
    }
    function liberar(limpiar) {
      estado.clienteId = null;
      campos.forEach(function (e) { e.disabled = false; if (limpiar) e.value = ''; });
      elegido.hidden = true; elegido.innerHTML = ''; q.hidden = false; caja.querySelector('label').hidden = false;
      res.hidden = true; aviso.hidden = true;
    }
    function ligarFilas(cont, lista) {
      cont.querySelectorAll('[data-cli]').forEach(function (b) {
        b.onclick = function () { var c = lista.filter(function (x) { return String(x.id) === b.getAttribute('data-cli'); })[0]; if (c) elegir(c); };
      });
    }
    q.oninput = function () {
      clearTimeout(timer);
      var t = q.value.trim();
      if (t.length < 2) { res.hidden = true; return; }
      timer = setTimeout(function () {
        api('/clientes?q=' + encodeURIComponent(t)).then(function (lista) {
          res.hidden = false;
          res.innerHTML = lista.length ? lista.map(filaCliente).join('') : '<p class="sin-mant">No hay clientes con ese dato: completa los datos de abajo para crear uno nuevo.</p>';
          ligarFilas(res, lista);
        }).catch(function () {});
      }, 250);
    };
    // Aviso de posible duplicado mientras se escribe a mano.
    function revisarParecidos() {
      if (estado.clienteId) return;
      clearTimeout(timerAviso);
      timerAviso = setTimeout(function () {
        var tel = elTel.value.replace(/\D/g, ''), correo = elCorreo.value.trim(), nombre = elNombre.value.trim();
        var consultas = [];
        if (tel.length >= 8) consultas.push(tel.slice(-8));
        if (correo.indexOf('@') > 0) consultas.push(correo);
        if (nombre.length >= 4 && nombre.indexOf(' ') > 0) consultas.push(nombre);
        if (!consultas.length) { aviso.hidden = true; return; }
        Promise.all(consultas.map(function (t) { return api('/clientes?q=' + encodeURIComponent(t)).catch(function () { return []; }); })).then(function (rs) {
          var vistos = {}, lista = [];
          rs.forEach(function (r) { r.forEach(function (c) { if (!vistos[c.id]) { vistos[c.id] = 1; lista.push(c); } }); });
          if (!lista.length || estado.clienteId) { aviso.hidden = true; return; }
          aviso.hidden = false;
          aviso.innerHTML = '<p>⚠️ Ya existe' + (lista.length === 1 ? ' un cliente parecido' : 'n clientes parecidos') + '. Si es el mismo, úsalo para no duplicarlo:</p>' + lista.slice(0, 4).map(filaCliente).join('');
          ligarFilas(aviso, lista);
        });
      }, 500);
    }
    campos.forEach(function (e) { e.addEventListener('input', revisarParecidos); });
    var api_ = {
      clienteId: function () { return estado.clienteId; },
      reset: function () { liberar(true); q.value = ''; },
    };
    buscadoresCliente[clave] = api_;
    return api_;
  }
  function clienteIdElegido(clave) { var b = buscadoresCliente[clave]; return b ? b.clienteId() : null; }

  // ---------- Nuevo vehículo ----------
  ligarBuscadorCliente('vehiculo', { nombre: 'f-cliente', correo: 'f-correo', telefono: 'f-telefono' });
  ligarBuscadorCliente('cita', { nombre: 'cita-nv-cliente', correo: 'cita-nv-correo', telefono: 'cita-nv-telefono' });
  function resetSelectMarcaNueva() {
    document.getElementById('f-marca').innerHTML = opcionesSelect(marcasCache, '', '+ Agregar marca nueva...');
    document.getElementById('f-marca-nueva').hidden = true;
    document.getElementById('f-marca-nueva').value = '';
  }
  ligarSelectNuevo('f-marca');
  document.getElementById('btn-nuevo-vehiculo').onclick = function () {
    resetSelectMarcaNueva();
    document.getElementById('form-vehiculo-wrap').hidden = false;
    document.getElementById('f-patente').focus();
  };
  document.getElementById('btn-cancelar-vehiculo').onclick = ocultarFormVehiculo;
  function ocultarFormVehiculo() {
    document.getElementById('form-vehiculo-wrap').hidden = true;
    if (buscadoresCliente.vehiculo) buscadoresCliente.vehiculo.reset();
    ['f-patente', 'f-modelo', 'f-anio', 'f-cliente', 'f-correo', 'f-telefono'].forEach(function (id) {
      document.getElementById(id).value = '';
    });
    resetSelectMarcaNueva();
    document.getElementById('f-combustible').value = 'bencina';
  }
  document.getElementById('btn-guardar-vehiculo').onclick = function () {
    valorFinalDeSelect('f-marca', 'marcas').then(function (marca) {
      var body = {
        patente: document.getElementById('f-patente').value.trim().toUpperCase(),
        marca: marca,
        modelo: document.getElementById('f-modelo').value.trim(),
        anio: document.getElementById('f-anio').value.trim(),
        combustible: document.getElementById('f-combustible').value,
        clienteId: clienteIdElegido('vehiculo') || undefined,
        clienteNombre: document.getElementById('f-cliente').value.trim(),
        clienteCorreo: document.getElementById('f-correo').value.trim(),
        clienteTelefono: document.getElementById('f-telefono').value.trim(),
      };
      return api('/vehiculos', { method: 'POST', body: body }).then(function (v) {
        ocultarFormVehiculo();
        avisar('Vehículo ' + v.patente + ' guardado.');
        cargarVehiculos();
      });
    }).catch(function (e) { avisar(e.message || 'No se pudo guardar el vehículo.', true); });
  };

  // ---------- Agenda del taller (bahías: elevadores + patio) ----------
  var timerBahiaPatente = {};

  var bahiaEntregaId = null;
  function cargarBahias() {
    if (!tieneAcceso('taller')) return;
    var cont = document.getElementById('grid-bahias');
    api('/bahias').then(function (lista) {
      // La sección "En espera" admite varios autos: cada uno es una tarjeta (con su propio id "e<cita>")
      // y al final queda una tarjeta vacía para dejar otro.
      var items = [], secciones = { entrega: [], espera: [] }; // items = elevadores y patio; secciones = columna lateral
      var bEntrega = lista.filter(function (x) { return x.tipo === 'entrega'; })[0];
      bahiaEntregaId = bEntrega ? bEntrega.id : null;
      lista.forEach(function (b) {
        if (b.tipo !== 'espera' && b.tipo !== 'entrega') { items.push({ b: b }); return; }
        var destino = secciones[b.tipo];
        var autos = b.autos || [];
        var n = autos.length;
        var tituloSec = b.tipo === 'entrega'
          ? '<div class="espera-titulo"><h3>Pendiente de entrega</h3><p>Terminados, esperando al cliente' + (n ? ' · <b>' + n + (n === 1 ? ' auto' : ' autos') + '</b>' : '') + '. Arrastra aquí un auto terminado.</p></div>'
          : '<div class="espera-titulo"><h3>En espera</h3><p>Esperando respuesta, diagnóstico o repuestos' + (n ? ' · <b>' + n + (n === 1 ? ' auto' : ' autos') + '</b>' : '') + '. Cada uno cuenta su tiempo.</p></div>';
        destino.push({ html: tituloSec });
        autos.forEach(function (a) { destino.push({ b: Object.assign({}, b, a, { id: 'e' + a.cita_id, bahia_real: b.id, nombre: b.tipo === 'entrega' ? 'Por entregar' : b.nombre }) }); });
        destino.push({ b: Object.assign({}, b, { vehiculo_id: null, cita_id: null, autos: null }) });
      });
      // En el computador, "Pendiente de entrega" y "En espera" van en una columna a la derecha, siempre a la vista;
      // en el celular quedan debajo, con atajos arriba para saltar a ellas.
      function nAutos(s) { return s.filter(function (it) { return it.b && it.b.vehiculo_id; }).length; }
      function htmlSeccion(id, arr) { return arr.length ? '<div class="tb-seccion" id="' + id + '">' + arr.map(function (it) { return it.html || renderBahiaCard(it.b); }).join('') + '</div>' : ''; }
      var atajos = '<div class="tb-atajos">' +
        (secciones.entrega.length ? '<button type="button" data-ir-sec="sec-entrega">📦 Pendiente de entrega (' + nAutos(secciones.entrega) + ')</button>' : '') +
        (secciones.espera.length ? '<button type="button" data-ir-sec="sec-espera">⏳ En espera (' + nAutos(secciones.espera) + ')</button>' : '') + '</div>';
      cont.innerHTML = atajos + '<div class="tb-wrap"><div class="tb-principal">' +
        items.map(function (it) { return renderBahiaCard(it.b); }).join('') + '</div>' +
        '<div class="tb-lateral">' + htmlSeccion('sec-entrega', secciones.entrega) + htmlSeccion('sec-espera', secciones.espera) + '</div></div>';
      cont.querySelectorAll('[data-ir-sec]').forEach(function (bt) {
        bt.onclick = function () { var el = document.getElementById(bt.getAttribute('data-ir-sec')); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
      });
      items.concat(secciones.entrega, secciones.espera).forEach(function (it) { if (it.b) ligarAccionesBahia(it.b); });
      cargarAvisoEntregas();
      ligarArrastreBahias(cont);
      // Las tarjetas recién se acaban de recrear (nuevos <select> vacíos) — si las citas
      // pendientes ya estaban cargadas de antes, hay que rellenarlas de nuevo ahora que los
      // elementos existen en el DOM (si todavía no habían cargado, cargarCitasPendientes()
      // de abajo las va a rellenar apenas lleguen).
      actualizarSelectoresPendientes();
    }).catch(function (e) {
      cont.innerHTML = '<p class="sin-mant">' + escapeHtml(e.message || 'No se pudo cargar la agenda del taller.') + '</p>';
    });
    cargarCitasPendientes();
  }

  // Arrastrar un auto que ya está en un elevador/patio a otro: si el destino está libre lo mueve;
  // si está ocupado, los dos autos intercambian de lugar (rotar). Con mouse (arrastrar y soltar)
  // y con el dedo (mantener apretado la tarjeta ~medio segundo y arrastrar).
  function infoCardBahia(id) {
    var el = document.getElementById('bahia-' + id);
    return { bahia: (el && el.getAttribute('data-bahia-real')) || String(id), cita: (el && el.getAttribute('data-cita')) || null, espera: !!(el && el.hasAttribute('data-espera')), tipo: (el && el.getAttribute('data-tipo')) || '' };
  }
  function moverAutoDeBahia(desde, hasta, destinoOcupado) {
    if (!desde || !hasta || String(desde) === String(hasta)) return;
    var o = infoCardBahia(desde), d = infoCardBahia(hasta);
    if (o.bahia === d.bahia) return; // ya está en esa sección
    api('/bahias/' + o.bahia + '/mover-auto', { method: 'POST', body: { a_bahia_id: Number(d.bahia), cita_id: o.cita ? Number(o.cita) : undefined } })
      .then(function (r) {
        avisar(r && r.intercambio ? 'Autos intercambiados de lugar.' : (d.tipo === 'entrega' ? 'Auto terminado: quedó pendiente de entrega y se avisó a Andy.' : (d.espera ? 'Auto puesto en espera.' : 'Auto cambiado de elevador.')));
        cargarBahias(); cargarCalendarioSemana();
      })
      .catch(function (e) { avisar(e.message || 'No se pudo cambiar de elevador.', true); });
  }
  function ligarArrastreBahias(cont) {
    var origenId = null;
    cont.querySelectorAll('.bahia-card.ocupada[draggable="true"]').forEach(function (card) {
      card.addEventListener('dragstart', function (ev) {
        origenId = card.getAttribute('data-bahia-id');
        ev.dataTransfer.effectAllowed = 'move';
        try { ev.dataTransfer.setData('text/plain', origenId); } catch (e) { /* ignorar */ }
        card.classList.add('arrastrando');
      });
      card.addEventListener('dragend', function () {
        origenId = null;
        card.classList.remove('arrastrando');
        cont.querySelectorAll('.bahia-card.drop-sobre').forEach(function (c) { c.classList.remove('drop-sobre'); });
      });
    });
    cont.querySelectorAll('.bahia-card').forEach(function (card) {
      card.addEventListener('dragover', function (ev) {
        if (!origenId || card.getAttribute('data-bahia-id') === origenId) return;
        ev.preventDefault();
        ev.dataTransfer.dropEffect = 'move';
        card.classList.add('drop-sobre');
      });
      card.addEventListener('dragleave', function (ev) {
        if (!card.contains(ev.relatedTarget)) card.classList.remove('drop-sobre');
      });
      card.addEventListener('drop', function (ev) {
        ev.preventDefault();
        card.classList.remove('drop-sobre');
        var desde = origenId || ev.dataTransfer.getData('text/plain');
        origenId = null;
        moverAutoDeBahia(desde, card.getAttribute('data-bahia-id'));
      });
    });

    // ----- Dedo (celular / tablet): mantener apretado y arrastrar -----
    var timer = null, activo = null, x0 = 0, y0 = 0, sobre = null;
    function limpiarSobre() { cont.querySelectorAll('.bahia-card.drop-sobre').forEach(function (c) { c.classList.remove('drop-sobre'); }); }
    function terminar() {
      clearTimeout(timer); timer = null;
      if (activo) activo.classList.remove('arrastrando');
      limpiarSobre(); activo = null; sobre = null;
    }
    cont.querySelectorAll('.bahia-card.ocupada').forEach(function (card) {
      card.addEventListener('touchstart', function (ev) {
        var ctl = ev.target.closest('button,input,select,textarea,a,label');
        if (ev.touches.length !== 1 || (ctl && !ctl.classList.contains('bh-resumen'))) return;
        x0 = ev.touches[0].clientX; y0 = ev.touches[0].clientY;
        clearTimeout(timer);
        timer = setTimeout(function () {
          activo = card; card.classList.add('arrastrando');
          if (navigator.vibrate) { try { navigator.vibrate(30); } catch (e) { /* ignorar */ } }
        }, 450);
      }, { passive: true });
      card.addEventListener('touchmove', function (ev) {
        var t = ev.touches[0];
        if (!activo) {
          if (Math.abs(t.clientX - x0) > 10 || Math.abs(t.clientY - y0) > 10) { clearTimeout(timer); timer = null; }
          return;
        }
        ev.preventDefault(); // ya está arrastrando: que la pantalla no se desplace
        var el = document.elementFromPoint(t.clientX, t.clientY);
        var dest = el && el.closest('.bahia-card');
        limpiarSobre();
        sobre = dest && dest !== activo ? dest : null;
        if (sobre) sobre.classList.add('drop-sobre');
      }, { passive: false });
      card.addEventListener('touchend', function () {
        var desde = activo && activo.getAttribute('data-bahia-id');
        var hasta = sobre && sobre.getAttribute('data-bahia-id');
        var movio = !!activo;
        if (movio) { // que soltar el dedo no cuente como "tocar" para plegar/desplegar la tarjeta
          var tragar = function (e2) { e2.stopPropagation(); e2.preventDefault(); };
          card.addEventListener('click', tragar, { capture: true, once: true });
          setTimeout(function () { card.removeEventListener('click', tragar, true); }, 600);
        }
        terminar();
        if (movio && desde && hasta) moverAutoDeBahia(desde, hasta);
      });
      card.addEventListener('touchcancel', terminar);
      card.addEventListener('contextmenu', function (ev) { if (activo || timer) ev.preventDefault(); });
    });
  }

  // ---------- Citas pendientes de elevador (agendadas por Andy, sin bahía todavía) ----------
  // Ya no se muestran como una lista aparte (sobraba: cada tarjeta de elevador/patio
  // disponible ya tiene su propio selector "Entrar una cita pendiente de hoy") — esta función
  // solo mantiene el cache que alimenta esos selectores.
  var citasPendientesCache = [];

  function cargarCitasPendientes() {
    if (!tieneAcceso('taller')) return;
    api('/citas/pendientes').then(function (lista) {
      citasPendientesCache = lista;
      actualizarSelectoresPendientes();
      pintarMasTardeHoy(lista);
    }).catch(function () {
      citasPendientesCache = [];
      var cont = document.getElementById('lista-mas-tarde');
      if (cont) cont.innerHTML = '<p class="sin-mant">No se pudo cargar lo que viene hoy.</p>';
    });
  }

  // "Más tarde hoy": las citas de hoy que todavía no entran al taller, en orden de hora, con el
  // tiempo que falta, para ir preparando elevador/repuestos. Se refresca solo cada minuto
  // mientras la pestaña Taller está abierta.
  function minutosDe(hhmm) {
    var p = String(hhmm || '').split(':');
    return Number(p[0]) * 60 + Number(p[1] || 0);
  }
  function textoDuracion(min) {
    min = Math.abs(min);
    if (min < 60) return min + ' min';
    var h = Math.floor(min / 60), m = min % 60;
    return h + ' h' + (m ? ' ' + m + ' min' : '');
  }
  function pintarMasTardeHoy(lista) {
    var cont = document.getElementById('lista-mas-tarde');
    if (!cont) return;
    if (!lista.length) { cont.innerHTML = '<p class="sin-mant">No hay más autos agendados para hoy.</p>'; return; }
    cont.innerHTML = lista.map(function (c) {
      var diff = minutosDe(c.hora_inicio) - minutosDe(c.hora_ahora);
      var clase = diff < 0 ? ' tarde' : (diff <= 60 ? ' pronto' : '');
      var cuando = diff < 0 ? 'Debió llegar hace ' + textoDuracion(diff) : (diff === 0 ? 'Llega ahora' : 'Llega en ' + textoDuracion(diff));
      var tareas = Array.isArray(c.tareas) ? c.tareas : [];
      var chips = tareas.map(function (t) { return '<span>' + escapeHtml(t && t.nombre ? t.nombre : String(t)) + '</span>'; }).join('');
      var auto = [c.marca, c.modelo].filter(Boolean).join(' ');
      return '<div class="mt-item' + clase + '">' +
        '<div class="mt-hora">' + horaCorta(c.hora_inicio) + '</div>' +
        '<div style="flex:1;min-width:0">' +
          '<div><span class="mt-patente">' + escapeHtml(c.patente) + '</span> <span class="mt-auto">' + escapeHtml(auto) +
            (c.cliente_nombre ? ' · ' + escapeHtml(c.cliente_nombre) : '') + '</span></div>' +
          '<div class="mt-cuando">' + cuando + (c.bahia_sugerida ? ' · elevador sugerido: ' + escapeHtml(c.bahia_sugerida) : '') +
            (c.confirmada_cliente ? ' · ✓ cliente confirmó' : '') + '</div>' +
          (chips ? '<div class="mt-trabajos">' + chips + '</div>' : '') +
          (c.nota ? '<div class="mt-auto" style="margin-top:4px">' + escapeHtml(c.nota) + '</div>' : '') +
        '</div></div>';
    }).join('');
  }
  setInterval(function () {
    var sec = document.getElementById('vista-taller');
    if (usuarioActual && sec && !sec.hidden && !document.hidden) cargarCitasPendientes();
  }, 60000);

  // Rellena el selector "Entrar una cita pendiente de hoy" dentro de cada tarjeta de elevador
  // disponible que ya esté en el DOM, con la lista de citas pendientes recién cargada.
  function actualizarSelectoresPendientes() {
    document.querySelectorAll('select[id^="bahia-pendiente-"]').forEach(function (sel) {
      var valorPrevio = sel.value;
      if (!citasPendientesCache.length) {
        sel.innerHTML = '<option value="">No hay citas pendientes</option>';
        return;
      }
      sel.innerHTML = '<option value="">Elegir cita pendiente...</option>' + citasPendientesCache.map(function (c) {
        var etiqueta = horaCorta(c.hora_inicio) + ' — ' + c.patente + ' ' + (c.marca || '') + ' ' + (c.modelo || '');
        if (c.bahia_sugerida) etiqueta += ' (sugerido: ' + c.bahia_sugerida + ')';
        return '<option value="' + c.id + '">' + escapeHtml(etiqueta.trim()) + '</option>';
      }).join('');
      if (valorPrevio && citasPendientesCache.some(function (c) { return String(c.id) === valorPrevio; })) {
        sel.value = valorPrevio;
      }
    });
  }

  // Sube la foto del tablero en segundo plano (no frena el ingreso si falla).
  function subirFotoTablero(citaId, archivo) {
    comprimirFoto(archivo).then(function (src) {
      if (!src) return;
      return api('/citas/' + citaId + '/foto', { method: 'PATCH', body: { campo: 'tablero', valor: src } });
    }).catch(function () { avisar('El auto entró, pero no se pudo guardar la foto del tablero.', true); });
  }
  function ingresarCitaPendiente(bId) {
    var sel = document.getElementById('bahia-pendiente-' + bId);
    var citaId = sel ? sel.value : '';
    if (!citaId) { avisar('Elige qué cita pendiente va a entrar.', true); return; }
    var inpTab = document.getElementById('bahia-tablero-' + bId);
    var archivoTab = inpTab && inpTab.files && inpTab.files[0];
    api('/citas/' + citaId + '/ingresar', { method: 'POST', body: { bahia_id: bId } })
      .then(function () {
        if (archivoTab) subirFotoTablero(citaId, archivoTab);
        avisar('Auto ingresado.');
        cargarBahias();
        cargarCalendarioSemana();
      })
      .catch(function (e) { avisar(e.message || 'No se pudo ingresar el vehículo.', true); });
  }

  function renderBahiaCard(b) {
    var ocupada = !!b.vehiculo_id;
    var esEntrega = b.tipo === 'entrega';
    var esEspera = b.tipo === 'espera' || esEntrega; // secciones que admiten varios autos
    var tipoTxt = b.tipo === 'patio' ? 'Patio de espera' : (esEntrega ? 'Autos terminados' : (esEspera ? 'Dejar otro auto en espera' : 'Elevador'));
    var header =
      '<div class="bahia-header">' +
        '<div><span class="bahia-nombre">' + escapeHtml(b.nombre) + '</span><br><span class="bahia-tipo">' + tipoTxt + '</span></div>' +
        (esEspera ? '' : '<span class="bahia-estado-chip' + (ocupada ? ' ocupada' : '') + '">' + (ocupada ? 'Ocupada' : 'Disponible') + '</span>') +
      '</div>';

    if (!ocupada && esEntrega) {
      return '<div class="bahia-card" id="bahia-' + b.id + '" data-bahia-id="' + b.id + '" data-tipo="entrega" data-espera="1">' + header +
        '<p class="bahia-disponible-txt">Arrastra aquí un auto terminado para dejar libre el elevador.</p></div>';
    }
    if (!ocupada) {
      delete bahiaAbierta[b.id]; // el próximo auto vuelve a empezar plegado
      return '<div class="bahia-card" id="bahia-' + b.id + '" data-bahia-id="' + b.id + '">' + header +
        '<p class="bahia-disponible-txt">' + (esEspera ? 'Aquí caben todos los autos que necesites.' : 'Sin auto asignado.') + '</p>' +
        '<div class="bahia-pendiente-wrap">' +
          '<div class="campo"><label for="bahia-pendiente-' + b.id + '">Entrar una cita pendiente de hoy</label>' +
            '<select id="bahia-pendiente-' + b.id + '"><option value="">Cargando...</option></select>' +
          '</div>' +
          '<div class="acciones-form"><button class="btn btn-primario" id="bahia-ingresar-' + b.id + '" type="button">' + (b.tipo === 'espera' ? 'Dejar en espera' : 'Ingresar al ' + (b.tipo === 'patio' ? 'patio' : 'elevador')) + '</button></div>' +
        '</div>' +
        '<label class="bh-tablero-lbl">📷 Foto del tablero al ingresar (opcional)<input type="file" accept="image/*" id="bahia-tablero-' + b.id + '" style="display:none" /><span class="bh-tablero-ok" id="bahia-tablero-ok-' + b.id + '"></span></label>' +
        '<button type="button" class="bh-sincita" id="bahia-sincita-' + b.id + '">+ Llegó un auto sin cita</button>' +
      '</div>';
    }

    var combTxt = b.combustible === 'diesel' ? 'Petróleo' : (b.combustible ? 'Bencina' : '');
    var autoLinea = escapeHtml(b.marca || '') + ' ' + escapeHtml(b.modelo || '') + (b.anio ? ' · ' + escapeHtml(b.anio) : '') + (combTxt ? ' · ' + combTxt : '');
    var tareas = Array.isArray(b.tareas) ? b.tareas : [];
    var hechas = tareas.filter(function (t) { return t && t.estado === 'realizado'; }).length;
    var tareasHtml = tareas.length
      ? '<div class="bh-trabajo"><div class="bh-trabajo-top"><h4>Trabajo de hoy</h4><span>' + hechas + ' de ' + tareas.length + ' listo</span></div>' +
        tareas.map(function (t, i) {
          var hecha = t && t.estado === 'realizado';
          var no = t && t.estado === 'no_realizado';
          return '<div class="bh-tarea-fila">' +
            '<button type="button" class="bh-tarea' + (hecha ? ' hecha' : '') + (no ? ' no-realizada' : '') + '" data-tarea-idx="' + i + '" aria-pressed="' + (hecha ? 'true' : 'false') + '">' +
            '<span class="bh-check">' + (hecha ? '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>' : (no ? '✕' : '')) + '</span>' +
            '<span class="bh-tarea-txt">' + escapeHtml(t && t.nombre ? t.nombre : String(t)) + (no ? '<small class="bh-tarea-motivo">No se pudo: ' + escapeHtml(t.motivo || 'sin motivo') + '</small>' : '') + (t && detalleTarea(t) ? '<small class="bh-tarea-det">' + escapeHtml(detalleTarea(t)) + '</small>' : '') + '</span></button>' +
            (hecha ? '' : (no ? '' : '<button type="button" class="bh-tarea-no" data-no-idx="' + i + '" aria-label="No se pudo realizar ' + escapeHtml(t && t.nombre ? t.nombre : '') + '">No se pudo</button>')) +
            '</div>';
        }).join('') + '</div>'
      : '';
    var notaHtml = b.nota
      ? '<div class="bahia-nota">' + escapeHtml(b.nota) + '</div>'
      : (tareas.length ? '' : '<div class="bahia-nota vacia">Sin nota — no se especificó qué se le está haciendo.</div>');
    var atrasadoHtml = b.atrasado
      ? '<span class="bahia-estado-chip atrasado-chip">⚠️ Atraso / problema</span>' : '';
    var tabActual = tabBahia[b.id] || 'ultima';

    var abierta = !!bahiaAbierta[b.id];
    var chipTxt = esEspera ? (esEntrega ? '✓ ' : '⏳ ') + escapeHtml(tiempoEspera(b.en_espera_desde || b.ingresado_en)) : (b.listo_en ? '✓ Listo' : escapeHtml(tiempoDesde(b.ingresado_en)));
    return '<div class="bahia-card ocupada' + (esEspera ? ' en-espera' : '') + (b.atrasado ? ' atrasado' : '') + (abierta ? ' abierta' : '') + '" id="bahia-' + b.id + '" data-bahia-id="' + b.id + '"' + (esEspera ? ' data-espera="1" data-tipo="' + b.tipo + '" data-bahia-real="' + b.bahia_real + '" data-cita="' + b.cita_id + '"' : '') + ' draggable="true">' +
      // Resumen siempre visible (elevador + patente): al tocarlo se despliega o se pliega el detalle.
      '<button type="button" class="bh-resumen" id="bahia-toggle-' + b.id + '" aria-expanded="' + abierta + '">' +
        '<span class="bh-res-elev">' + escapeHtml(b.nombre) + '</span>' +
        '<span class="bh-res-placa">' + escapeHtml(b.patente) + (autoDe(b) ? '<small class="bh-res-auto">' + escapeHtml(autoDe(b)) + '</small>' : '') + '</span>' +
        '<span class="bahia-estado-chip ' + ((b.listo_en && !esEspera) || esEntrega ? 'lista' : 'ocupada') + '" title="' + (esEntrega ? 'Tiempo que lleva pendiente de entrega' : esEspera ? 'Tiempo que lleva en espera' : 'Tiempo en horario hábil del taller') + '">' + chipTxt + '</span>' +
        '<span class="bh-res-flecha" aria-hidden="true">▾</span></button>' +
      '<div class="bh-detalle">' +
      '<button type="button" class="bh-patente" id="bahia-orden-' + b.id + '" aria-label="Ver orden de trabajo de ' + escapeHtml(b.patente) + '">' +
        '<span class="bh-patente-txt">' + escapeHtml(b.patente) + '</span><span class="bh-patente-hint">Ver orden<br>de trabajo</span></button>' +
      atrasadoHtml +
      '<div class="bh-auto">' + autoLinea + '</div>' +
      '<div class="bh-cliente">' + (b.cliente_nombre ? escapeHtml(b.cliente_nombre) + ' · ' : '') + (esEspera ? (esEntrega ? 'pendiente de entrega desde ' : 'en espera desde ') + fechaHoraEspera(b.en_espera_desde || b.ingresado_en) : 'ingresó a las ' + horaDeTimestamp(b.ingresado_en)) + '</div>' +
      tareasHtml + notaHtml +
      '<div class="bh-tabs" role="tablist" aria-label="Información del auto">' +
        '<button type="button" role="tab" class="bh-tab' + (tabActual === 'ultima' ? ' activa' : '') + '" data-bh-tab="ultima" aria-selected="' + (tabActual === 'ultima') + '">Última visita</button>' +
        '<button type="button" role="tab" class="bh-tab' + (tabActual === 'hist' ? ' activa' : '') + '" data-bh-tab="hist" id="bahia-tab-hist-' + b.id + '" aria-selected="' + (tabActual === 'hist') + '">Historial</button>' +
      '</div>' +
      '<div id="bahia-hist-' + b.id + '" class="bh-panel"><p class="sin-mant">Cargando historial...</p></div>' +
      (esEspera ? '' : b.listo_en
        ? '<div class="bh-listo"><span>✓ Listo para entregar · desde las ' + horaDeTimestamp(b.listo_en) + '</span><button type="button" id="bahia-deshacer-' + b.id + '">Deshacer</button></div>'
        : (bahiaEntregaId ? '' : '<button type="button" class="bh-terminar" id="bahia-terminar-' + b.id + '">Terminé — avisar a Andy</button>')) +
      (!esEspera && bahiaEntregaId ? '<button type="button" class="bh-terminar" id="bahia-sacar-' + b.id + '">' + (b.listo_en ? 'Sacar del elevador → pendiente de entrega' : 'Terminé y sacar del elevador') + '</button>' : '') +
      '<div class="bh-acciones">' +
        '<button class="btn btn-secundario" id="bahia-detalle-' + b.id + '" type="button">Detalle y comentarios</button>' +
        '<button class="btn btn-primario" id="bahia-liberar-' + b.id + '" type="button" data-texto="' + (b.listo_en || esEspera ? 'Entregado' : 'Liberar elevador') + '">' + (b.listo_en || esEspera ? 'Entregado' : 'Liberar elevador') + '</button>' +
      '</div>' +
      '</div>' +
    '</div>';
  }

  // ---- Tarjeta del auto en el elevador (vista mecánico): helpers de historial ----
  var tabBahia = {};   // bahia id -> 'ultima' | 'hist'
  var bahiaAbierta = {}; // bahia id -> true si el detalle está desplegado (se recuerda al refrescar)
  var histCache = {};  // vehiculo id -> mantenciones (solo lectura, ya sin costos para no administradores)
  var MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  // Horario hábil del taller (hora de Chile): lun–jue 9:00–18:30, vie 9:00–18:00, sáb 10:00–14:00,
  // domingo cerrado. El tiempo "en el taller" cuenta solo dentro de ese horario.
  var VENTANAS_HABILES = { 1: [540, 1110], 2: [540, 1110], 3: [540, 1110], 4: [540, 1110], 5: [540, 1080], 6: [600, 840] };
  var fmtChile = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  function minutosLocalesChile(fecha) {
    var p = {};
    fmtChile.formatToParts(fecha).forEach(function (x) { p[x.type] = x.value; });
    return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)) / 86400000 * 1440 + Number(p.hour) * 60 + Number(p.minute);
  }
  function minutosHabilesDesde(iso) {
    var a = minutosLocalesChile(new Date(iso)), b = minutosLocalesChile(new Date());
    var total = 0;
    for (var d = Math.floor(a / 1440); d <= Math.floor(b / 1440); d++) {
      var v = VENTANAS_HABILES[new Date(d * 86400000).getUTCDay()];
      if (!v) continue;
      var fin = Math.min(b, d * 1440 + v[1]), ini = Math.max(a, d * 1440 + v[0]);
      if (fin > ini) total += fin - ini;
    }
    return total;
  }
  function tiempoDesde(iso) {
    var min = Math.max(0, Math.round(minutosHabilesDesde(iso)));
    if (min < 60) return min + ' min';
    var h = Math.floor(min / 60), m = min % 60;
    return h + ' h' + (m ? ' ' + m + ' min' : '');
  }
  // Tiempo REAL (corrido, no solo horario hábil) que lleva un auto en espera: puede ser de días.
  function tiempoEspera(iso) {
    var min = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
    if (min < 1) return 'recién';
    if (min < 60) return min + ' min';
    var h = Math.floor(min / 60), m = min % 60;
    if (h < 24) return h + ' h' + (m ? ' ' + m + ' min' : '');
    var d = Math.floor(h / 24);
    return d + (d === 1 ? ' día ' : ' días ') + (h % 24) + ' h';
  }
  function fechaHoraEspera(iso) {
    var d = new Date(iso), hoy = new Date();
    var hora = horaDeTimestamp(iso);
    if (ymd(d) === ymd(hoy)) return 'hoy ' + hora;
    return ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'][d.getDay()] + ' ' + pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1) + ' ' + hora;
  }
  function fechaCorta(iso) {
    var d = String(iso || '').slice(0, 10).split('-');
    if (d.length < 3) return '';
    return Number(d[2]) + ' ' + MESES_CORTOS[Number(d[1]) - 1] + ' ' + d[0];
  }
  function haceTiempo(iso) {
    var dias = Math.floor((Date.now() - new Date(String(iso).slice(0, 10) + 'T12:00:00').getTime()) / 86400000);
    if (dias < 1) return 'hoy';
    if (dias < 30) return 'hace ' + dias + (dias === 1 ? ' día' : ' días');
    if (dias < 365) { var ms = Math.floor(dias / 30); return 'hace ' + ms + (ms === 1 ? ' mes' : ' meses'); }
    var an = Math.floor(dias / 365); return 'hace ' + an + (an === 1 ? ' año' : ' años');
  }
  function chipsMantencion(m, combustible) {
    var c = [];
    if (m.aceite) c.push('Aceite ' + m.aceite + (m.litros ? ' · ' + m.litros : ''));
    if (m.filtro_aceite) c.push('Filtro aceite' + (m.filtro_aceite_codigo ? ' ' + m.filtro_aceite_codigo : ''));
    if (m.filtro_aire) c.push('Filtro aire' + (m.filtro_aire_codigo ? ' ' + m.filtro_aire_codigo : ''));
    if (m.filtro_polen) c.push('Filtro polen' + (m.filtro_polen_codigo ? ' ' + m.filtro_polen_codigo : ''));
    if (m.filtro_combustible) c.push(labelCombustible(combustible) + (m.filtro_combustible_codigo ? ' ' + m.filtro_combustible_codigo : ''));
    return c;
  }
  function pintarPanelBahia(b) {
    var cont = document.getElementById('bahia-hist-' + b.id);
    if (!cont) return;
    var lista = histCache[b.vehiculo_id];
    var btnHist = document.getElementById('bahia-tab-hist-' + b.id);
    if (!lista) { cont.innerHTML = '<p class="sin-mant">Cargando historial...</p>'; return; }
    if (btnHist) btnHist.textContent = 'Historial (' + lista.length + ')';
    if (!lista.length) {
      cont.innerHTML = '<p class="sin-mant">Primera vez que viene: todavía no hay mantenciones registradas de este auto.</p>';
      return;
    }
    if ((tabBahia[b.id] || 'ultima') === 'ultima') {
      var m = lista[0];
      var tiles = [];
      if (m.aceite) tiles.push(['Aceite', m.aceite, m.litros || '']);
      if (m.filtro_aceite) tiles.push(['Filtro de aceite', m.filtro_aceite_codigo || 'Sí', '']);
      if (m.filtro_aire) tiles.push(['Filtro de aire', m.filtro_aire_codigo || 'Sí', '']);
      if (m.filtro_polen) tiles.push(['Filtro de polen', m.filtro_polen_codigo || 'Sí', '']);
      if (m.filtro_combustible) tiles.push([labelCombustible(b.combustible), m.filtro_combustible_codigo || 'Sí', '']);
      cont.innerHTML =
        '<div class="bh-ult-top"><strong>' + escapeHtml(fechaCorta(m.fecha)) + ' · ' + escapeHtml(haceTiempo(m.fecha)) + '</strong>' +
          (m.km ? '<span>' + Number(m.km).toLocaleString('es-CL') + ' km</span>' : '') + '</div>' +
        (tiles.length ? '<div class="bh-label">Lo que usamos la última vez</div><div class="bh-tiles">' + tiles.map(function (t) {
          return '<div class="bh-tile"><small>' + escapeHtml(t[0]) + '</small><b>' + escapeHtml(t[1]) + '</b>' + (t[2] ? '<small>' + escapeHtml(t[2]) + '</small>' : '') + '</div>';
        }).join('') + '</div>' : '') +
        (m.tecnico || m.notas || m.dueno_nombre ? '<div class="bh-det">' + escapeHtml([m.dueno_nombre ? 'Dueño: ' + m.dueno_nombre : '', m.tecnico ? 'Técnico: ' + m.tecnico : '', m.notas || ''].filter(Boolean).join(' · ')) + '</div>' : '');
    } else {
      cont.innerHTML = '<ul class="bh-linea">' + lista.map(function (m) {
        var chips = chipsMantencion(m, b.combustible);
        var det = [m.dueno_nombre ? 'Dueño: ' + m.dueno_nombre : '', m.tecnico ? 'Técnico: ' + m.tecnico : '', m.notas || ''].filter(Boolean).join(' · ');
        return '<li><span class="bh-punto"></span><div class="bh-item">' +
          '<div class="bh-item-top"><b>' + escapeHtml(fechaCorta(m.fecha)) + '</b>' + (m.km ? '<span>' + Number(m.km).toLocaleString('es-CL') + ' km</span>' : '') + '</div>' +
          (chips.length ? '<div class="bh-chips">' + chips.map(function (c) { return '<span>' + escapeHtml(c) + '</span>'; }).join('') + '</div>' : '') +
          (det ? '<div class="bh-det">' + escapeHtml(det) + '</div>' : '') + '</div></li>';
      }).join('') + '</ul>';
    }
  }
  function cargarHistBahia(b) {
    if (histCache[b.vehiculo_id]) { pintarPanelBahia(b); return; }
    api('/vehiculos/' + b.vehiculo_id + '/historial-taller').then(function (d) {
      histCache[b.vehiculo_id] = d.mantenciones || [];
      pintarPanelBahia(b);
    }).catch(function (e) {
      var cont = document.getElementById('bahia-hist-' + b.id);
      if (cont) cont.innerHTML = '<p class="sin-mant">' + escapeHtml(e.message || 'No se pudo cargar el historial.') + '</p>';
    });
  }

  function ligarAccionesBahia(b) {
    if (!b.vehiculo_id && b.tipo === 'entrega') return;
    if (!b.vehiculo_id) {
      var inpTab = document.getElementById('bahia-tablero-' + b.id);
      inpTab.onchange = function () {
        document.getElementById('bahia-tablero-ok-' + b.id).textContent = inpTab.files && inpTab.files[0] ? ' ✓ lista' : '';
      };
      document.getElementById('bahia-sincita-' + b.id).onclick = function () {
        abrirModalCita('nueva', { bahia_id: b.id, bahia_nombre: b.nombre, ingresarAhora: true });
      };
      document.getElementById('bahia-ingresar-' + b.id).onclick = function () { ingresarCitaPendiente(b.id); };
      return;
    }
    document.getElementById('bahia-toggle-' + b.id).onclick = function () {
      var card = document.getElementById('bahia-' + b.id);
      var abre = !card.classList.contains('abierta');
      card.classList.toggle('abierta', abre);
      bahiaAbierta[b.id] = abre;
      this.setAttribute('aria-expanded', abre ? 'true' : 'false');
    };
    document.getElementById('bahia-orden-' + b.id).onclick = function () { abrirOrdenTrabajo(b.cita_id); };
    // Pestañas Última visita / Historial (solo lectura) y tareas marcables.
    document.querySelectorAll('#bahia-' + b.id + ' [data-bh-tab]').forEach(function (t) {
      t.onclick = function () {
        tabBahia[b.id] = t.getAttribute('data-bh-tab');
        document.querySelectorAll('#bahia-' + b.id + ' [data-bh-tab]').forEach(function (x) {
          var act = x === t; x.classList.toggle('activa', act); x.setAttribute('aria-selected', act ? 'true' : 'false');
        });
        pintarPanelBahia(b);
      };
    });
    cargarHistBahia(b);
    document.querySelectorAll('#bahia-' + b.id + ' [data-tarea-idx]').forEach(function (btn) {
      btn.onclick = function () {
        var idx = Number(btn.getAttribute('data-tarea-idx'));
        var nuevoEstado = (btn.classList.contains('hecha') || btn.classList.contains('no-realizada')) ? 'pendiente' : 'realizado';
        btn.disabled = true;
        api('/citas/' + b.cita_id + '/tarea', { method: 'PATCH', body: { idx: idx, estado: nuevoEstado } })
          .then(function () { cargarBahias(); })
          .catch(function (e) { btn.disabled = false; avisar(e.message || 'No se pudo marcar la tarea.', true); });
      };
    });
    document.querySelectorAll('#bahia-' + b.id + ' [data-no-idx]').forEach(function (btn) {
      btn.onclick = function () {
        var idx = Number(btn.getAttribute('data-no-idx'));
        var t = (b.tareas || [])[idx];
        pedirMotivoNoRealizado(t && t.nombre ? t.nombre : 'Trabajo', function (motivo) {
          api('/citas/' + b.cita_id + '/tarea', { method: 'PATCH', body: { idx: idx, estado: 'no_realizado', motivo: motivo } })
            .then(function () { cargarBahias(); })
            .catch(function (e) { avisar(e.message || 'No se pudo guardar.', true); });
        });
      };
    });
    document.getElementById('bahia-liberar-' + b.id).onclick = function (e) { liberarBahia(b.bahia_real || b.id, e.currentTarget, b.tipo === 'espera' ? b.cita_id : null); };
    var btnSacar = document.getElementById('bahia-sacar-' + b.id);
    if (btnSacar) btnSacar.onclick = function () { btnSacar.disabled = true; moverAutoDeBahia(b.id, bahiaEntregaId); };
    var btnTerminar = document.getElementById('bahia-terminar-' + b.id);
    if (btnTerminar) btnTerminar.onclick = function () {
      btnTerminar.disabled = true;
      api('/citas/' + b.cita_id + '/listo', { method: 'POST', body: { listo: true } })
        .then(function () { avisar('Listo: se avisó que el auto está terminado.'); cargarBahias(); })
        .catch(function (e) { btnTerminar.disabled = false; avisar(e.message || 'No se pudo marcar el auto como listo.', true); });
    };
    var btnDeshacer = document.getElementById('bahia-deshacer-' + b.id);
    if (btnDeshacer) btnDeshacer.onclick = function () {
      api('/citas/' + b.cita_id + '/listo', { method: 'POST', body: { listo: false } })
        .then(function () { cargarBahias(); })
        .catch(function (e) { avisar(e.message || 'No se pudo deshacer.', true); });
    };
    document.getElementById('bahia-detalle-' + b.id).onclick = function () {
      abrirModalCita('editar', {
        id: b.cita_id,
        bahia_id: b.bahia_real || b.id,
        bahia_nombre: b.nombre,
        ingresado_en: b.ingresado_en,
        hora_inicio: b.hora_inicio,
        hora_fin: b.hora_fin,
        nota: b.nota,
        atrasado: b.atrasado,
        patente: b.patente,
        marca: b.marca,
        modelo: b.modelo,
        cliente_nombre: b.cliente_nombre,
        fecha: b.fecha,
      });
    };
  }

  function llenarDatalistBahia(bId, q) {
    var dl = document.getElementById('bahia-dl-' + bId);
    if (!dl || !q) { if (dl) dl.innerHTML = ''; return; }
    api('/vehiculos?q=' + encodeURIComponent(q)).then(function (lista) {
      dl.innerHTML = lista.slice(0, 12).map(function (v) {
        var etiqueta = (v.marca || '') + ' ' + (v.modelo || '') + (v.cliente_nombre ? ' — ' + v.cliente_nombre : '');
        return '<option value="' + escapeHtml(v.patente) + '">' + escapeHtml(etiqueta.trim()) + '</option>';
      }).join('');
    }).catch(function () {});
  }

  function asignarBahia(bId) {
    var patente = document.getElementById('bahia-patente-' + bId).value.trim().toUpperCase();
    var nota = document.getElementById('bahia-nota-nueva-' + bId).value.trim();
    if (!patente) { avisar('Escribe la patente del vehículo.', true); return; }
    // Asignar "ahora" crea una cita de hoy sin hora de término — por eso, apenas se asigna,
    // ya aparece también en el calendario de más abajo (misma tabla, misma fuente de verdad).
    api('/bahias/' + bId + '/asignar', { method: 'POST', body: { patente: patente, nota: nota } })
      .then(function () { avisar('Auto asignado.'); cargarBahias(); cargarCalendarioSemana(); })
      .catch(function (e) { avisar(e.message || 'No se pudo asignar el vehículo.', true); });
  }

  function liberarBahia(bId, btn, citaId) {
    if (btn.getAttribute('data-confirmar') !== '1') {
      btn.setAttribute('data-confirmar', '1');
      var entregado = btn.getAttribute('data-texto') === 'Entregado';
      btn.textContent = entregado ? '¿Seguro? Sí, entregado' : '¿Seguro? Sí, liberar';
      clearTimeout(btn._t);
      btn._t = setTimeout(function () { btn.removeAttribute('data-confirmar'); btn.textContent = btn.getAttribute('data-texto') || 'Liberar'; }, 3000);
      return;
    }
    // Liberar le pone hora de término a la cita en curso (no la borra) — queda en el
    // calendario de hoy como un bloque ya terminado.
    api('/bahias/' + bId + '/liberar', { method: 'POST', body: citaId ? { cita_id: Number(citaId) } : undefined })
      .then(function () { avisar(btn.getAttribute('data-texto') === 'Entregado' ? 'Auto entregado.' : 'Bahía liberada.'); cargarBahias(); cargarCalendarioSemana(); })
      .catch(function (e) { avisar(e.message || 'No se pudo liberar la bahía.', true); });
  }

  // ---------- Calendario de mantenciones futuras por bahía ----------
  function pad2(n) { return String(n).padStart(2, '0'); }
  function ymd(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function lunesDeSemana(d) {
    var c = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    var dow = c.getDay(); // 0=domingo..6=sábado
    var diff = (dow === 0) ? -6 : (1 - dow); // la semana empieza el lunes
    c.setDate(c.getDate() + diff);
    return c;
  }
  // Cita de otro día (mañana o más) que el cliente todavía no confirma: el asesor debe encargarse.
  function citaSinConfirmar(c) {
    if (c.ingresado_en || c.no_show || c.confirmada_cliente || c.respuesta_cliente === 'no') return false;
    var d = new Date();
    var hoy = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    return String(c.fecha).slice(0, 10) > hoy;
  }
  // Motivos para marcar un trabajo como "no se pudo realizar".
  var MOTIVOS_NO_REALIZADO = ['Falta repuesto', 'Cliente no autorizó', 'Falta tiempo (queda para otra visita)', 'No corresponde / no era necesario', 'Otro motivo'];
  function pedirMotivoNoRealizado(nombre, alElegir) {
    var ov = document.createElement('div');
    ov.className = 'motivo-overlay';
    ov.innerHTML = '<div class="motivo-hoja" role="dialog" aria-label="Motivo"><h3>¿Por qué no se pudo?</h3><p class="motivo-sub">' + escapeHtml(nombre) + '</p>' +
      MOTIVOS_NO_REALIZADO.map(function (m, i) { return '<button type="button" class="motivo-op" data-m="' + i + '">' + escapeHtml(m) + '</button>'; }).join('') +
      '<input type="text" class="motivo-otro" placeholder="Escribe el motivo" hidden />' +
      '<div class="motivo-acc"><button type="button" class="btn-texto" data-cancelar>Cancelar</button><button type="button" class="btn btn-primario motivo-ok" hidden>Guardar</button></div></div>';
    document.body.appendChild(ov);
    function cerrar() { if (ov.parentNode) ov.parentNode.removeChild(ov); }
    var otro = ov.querySelector('.motivo-otro'), ok = ov.querySelector('.motivo-ok');
    ov.addEventListener('click', function (e) { if (e.target === ov || e.target.hasAttribute('data-cancelar')) cerrar(); });
    ov.querySelectorAll('.motivo-op').forEach(function (b) {
      b.onclick = function () {
        var m = MOTIVOS_NO_REALIZADO[Number(b.getAttribute('data-m'))];
        if (m === 'Otro motivo') { otro.hidden = false; ok.hidden = false; otro.focus(); return; }
        cerrar(); alElegir(m);
      };
    });
    ok.onclick = function () { var v = otro.value.trim(); if (!v) { otro.focus(); return; } cerrar(); alElegir(v); };
  }
  function autoDe(o) { return [o.marca, o.modelo].filter(Boolean).join(' '); }
  function autoHtml(o) { var a = autoDe(o); return a ? '<span class="cita-auto">' + escapeHtml(a) + '</span>' : ''; }
  function chipSinConfirmarHtml(c) {
    return citaSinConfirmar(c) ? '<span class="cita-estado cita-sinconf">⚠ Sin confirmar</span>' : '';
  }

  function horaCorta(h) {
    if (!h) return '';
    return String(h).slice(0, 5);
  }

  var calSemanaInicio = lunesDeSemana(new Date());
  var timerCitaPatente = null;
  var citaModoActual = 'nueva';
  // Si la cita actualmente abierta en el modal ya fue ingresada físicamente a una bahía — se
  // usa para decidir si "Terminar y generar informe" tiene que liberar esa bahía o no. No basta
  // con mirar si hay un bahia_id elegido: desde el 28-oct-2026 ese campo puede ser solo una
  // SUGERENCIA de Andy en una cita que todavía no entra a ningún lado.
  var citaActualIngresada = false;
  var calCitasCache = [];
  var calModo = 'dia'; // 'dia' = horas a la izquierda y un elevador por columna; 'semana' = resumen de 7 días
  try { if (localStorage.getItem('nacar_cal_modo') === 'semana') calModo = 'semana'; } catch (e) { /* ignorar */ }
  var calDiaSel = ymd(new Date());

  function minutosHora(h) {
    var p = String(h || '').split(':');
    return (Number(p[0]) || 0) * 60 + (Number(p[1]) || 0);
  }
  function hhmm(min) { return pad2(Math.floor(min / 60)) + ':' + pad2(min % 60); }

  // Vista "Día": eje de horas a la izquierda, un elevador por columna. Click en un espacio vacío
  // agenda a esa hora; arrastrar una cita la cambia de elevador y/o de hora.
  function pintarDiaConHoras(cont, bahiasList, citas, dias) {
    var PX = 1.2; // píxeles por minuto (72 px por hora)
    var delDia = citas.filter(function (c) { return String(c.fecha).slice(0, 10) === calDiaSel; });
    var hoyKey = ymd(new Date());

    var html = '<div class="td-dias">';
    dias.forEach(function (d) {
      var n = citas.filter(function (c) { return String(c.fecha).slice(0, 10) === d.key; }).length;
      html += '<button type="button" class="td-dia-btn' + (d.key === calDiaSel ? ' sel' : '') + (d.hoy ? ' hoy' : '') + '" data-dia="' + d.key + '">' +
        d.label + '<b>' + d.num + '</b><small>' + (n ? n + (n === 1 ? ' cita' : ' citas') : 'libre') + '</small></button>';
    });
    html += '</div>';

    // Horario del taller: lunes a jueves 9:00–18:30, viernes 9:00–18:00, sábado 10:00–14:00.
    // Se amplía solo si hay citas fuera de ese rango (así nunca se esconde una cita).
    var pd = calDiaSel.split('-');
    var dow = new Date(Number(pd[0]), Number(pd[1]) - 1, Number(pd[2])).getDay();
    var HORARIO = { 1: [540, 1110], 2: [540, 1110], 3: [540, 1110], 4: [540, 1110], 5: [540, 1080], 6: [600, 840] };
    var hor = HORARIO[dow] || [600, 840]; // domingo: cerrado, rango corto por defecto
    var ini = hor[0], fin = hor[1];
    var ahoraD = new Date();
    var minAhora = ahoraD.getHours() * 60 + ahoraD.getMinutes();
    // Fin real del bloque: un auto que está en el elevador crece hasta "ahora"; uno ya entregado
    // sin hora de término agendada se cierra a la hora en que salió (así un auto que llegó sin cita
    // queda reflejado en la agenda con lo que realmente estuvo).
    function finDeCita(c, a) {
      var prog = c.hora_fin ? minutosHora(c.hora_fin) : null;
      var fin;
      if (c.ingresado_en && !c.salida_en) fin = Math.max(prog || 0, minAhora, a + 40);
      else if (c.ingresado_en && c.salida_en && prog === null) fin = Math.max(minutosHora(horaDeTimestamp(c.salida_en)), a + 40);
      else fin = prog !== null ? prog : a + 60;
      return Math.min(fin, 24 * 60);
    }
    delDia.forEach(function (c) {
      var a = minutosHora(c.hora_inicio);
      var b = finDeCita(c, a);
      if (a < ini) ini = Math.floor(a / 60) * 60;
      if (b > fin) fin = Math.min(24 * 60, Math.ceil(b / 60) * 60);
    });
    var alto = (fin - ini) * PX;

    var cols = bahiasList.map(function (b) { return { id: String(b.id), nombre: b.nombre, ocupa: (b.vehiculo_id && calDiaSel === hoyKey) ? b.patente : '', ocupaAuto: autoDe(b) }; });
    if (delDia.some(function (c) { return !c.bahia_id; })) cols.push({ id: '', nombre: 'Sin elevador' });

    html += '<div class="td" style="grid-template-columns:52px repeat(' + cols.length + ',minmax(150px,1fr))">';
    html += '<div></div>';
    cols.forEach(function (c) { html += '<div class="td-cab' + (c.ocupa ? ' ocupada' : '') + '">' + escapeHtml(c.nombre) + (c.ocupa ? '<small>● Ocupado · ' + escapeHtml(c.ocupa) + (c.ocupaAuto ? ' · ' + escapeHtml(c.ocupaAuto) : '') + '</small>' : '') + '</div>'; });

    html += '<div class="td-eje" style="height:' + alto + 'px">';
    for (var m = ini; m <= fin; m += 60) {
      html += '<div class="td-hora" style="top:' + ((m - ini) * PX) + 'px">' + hhmm(m) + '</div>';
    }
    html += '</div>';

    cols.forEach(function (col) {
      var lista = delDia.filter(function (c) { return String(c.bahia_id || '') === col.id; });
      // Carriles para que dos citas que se pisan queden lado a lado.
      var fines = [];
      var items = lista.map(function (c) {
        var a = minutosHora(c.hora_inicio);
        var b = finDeCita(c, a);
        if (b - a < 40) b = a + 40;
        var lane = 0;
        while (fines[lane] !== undefined && fines[lane] > a) lane++;
        fines[lane] = b;
        return { c: c, a: a, b: b, lane: lane };
      });
      var nLanes = Math.max(1, fines.length);
      html += '<div class="td-col' + (calDiaSel === hoyKey ? ' hoy-col' : '') + (col.ocupa ? ' ocupada' : '') + '" style="height:' + alto + 'px" data-bahia-id="' + col.id + '" data-bahia-nombre="' + escapeHtml(col.nombre) + '">';
      for (var mm = ini; mm < fin; mm += 30) {
        html += '<div class="td-linea' + ((mm - ini) % 60 ? ' media' : '') + '" style="top:' + ((mm - ini) * PX) + 'px"></div>';
      }
      items.forEach(function (it) {
        var c = it.c;
        var ancho = 100 / nLanes;
        html += '<button type="button" class="cita-chip' + (c.atrasado ? ' atrasado' : '') + (c.no_show ? ' no-show' : '') + (c.confirmada_cliente ? ' confirmada' : '') + (c.respuesta_cliente === 'no' ? ' atrasado' : '') + (citaSinConfirmar(c) ? ' sin-confirmar' : '') + (c.ingresado_en && !c.salida_en ? ' en-taller' : '') + (c.ingresado_en && c.salida_en ? ' entregado' : '') + '" data-cita-id="' + c.id + '"' + ((c.ingresado_en || c.no_show || !puedeEditarAgenda()) ? '' : ' draggable="true"') +
          ' style="top:' + ((it.a - ini) * PX) + 'px;height:' + ((it.b - it.a) * PX - 2) + 'px;left:calc(' + (it.lane * ancho) + '% + 2px);width:calc(' + ancho + '% - 4px)">' +
          (c.atrasado ? '⚠️ ' : '') + (c.no_show ? '🚫 ' : '') + (c.confirmada_cliente ? '✓ ' : '') + (c.respuesta_cliente === 'no' ? '✗ ' : '') +
          '<span class="cita-hora">' + horaCorta(c.hora_inicio) + (c.hora_fin ? '–' + horaCorta(c.hora_fin) : (c.salida_en ? '–' + horaDeTimestamp(c.salida_en) : '')) + '</span>' +
          '<span class="cita-patente">' + escapeHtml(c.patente) + '</span>' + autoHtml(c) +
          (c.ingresado_en && !c.salida_en ? '<span class="cita-estado">● En el taller' + (c.desde_txt ? ' desde ' + c.desde_txt : '') + '</span>' : (c.ingresado_en && c.salida_en ? '<span class="cita-estado">✓ Entregado</span>' : '')) + chipSinConfirmarHtml(c) +
          (c.nota ? '<span class="cita-nota-prev">' + escapeHtml(c.nota) + '</span>' : '') +
          '</button>';
      });
      if (calDiaSel === hoyKey) {
        var ahora = new Date();
        var mAhora = ahora.getHours() * 60 + ahora.getMinutes();
        if (mAhora >= ini && mAhora <= fin) html += '<div class="td-ahora" style="top:' + ((mAhora - ini) * PX) + 'px"></div>';
      }
      html += '</div>';
    });
    html += '</div><p class="td-hint">Toca un espacio vacío para agendar a esa hora. Arrastra una cita para cambiarla de hora o de elevador.</p>';

    cont.className = 'grid-calendario modo-dia';
    cont.innerHTML = html;

    cont.querySelectorAll('.td-dia-btn').forEach(function (b) {
      b.onclick = function () { calDiaSel = b.getAttribute('data-dia'); cargarCalendarioSemana(); };
    });
    cont.querySelectorAll('.cita-chip').forEach(function (btn) {
      btn.onclick = function (ev) {
        ev.stopPropagation();
        var c = calCitasCache.find(function (x) { return String(x.id) === btn.getAttribute('data-cita-id'); });
        if (c) abrirModalCita('editar', c);
      };
    });

    var arrastrada = null, agarre = 0;
    cont.querySelectorAll('.cita-chip[draggable="true"]').forEach(function (chip) {
      chip.addEventListener('dragstart', function (ev) {
        arrastrada = chip.getAttribute('data-cita-id');
        agarre = ev.clientY - chip.getBoundingClientRect().top;
        ev.dataTransfer.effectAllowed = 'move';
        try { ev.dataTransfer.setData('text/plain', arrastrada); } catch (e) { /* ignorar */ }
        chip.classList.add('arrastrando');
      });
      chip.addEventListener('dragend', function () {
        arrastrada = null;
        chip.classList.remove('arrastrando');
        cont.querySelectorAll('.td-col.drop-sobre').forEach(function (c) { c.classList.remove('drop-sobre'); });
      });
    });

    function minutosDesdeY(colEl, clientY, restar) {
      var y = clientY - colEl.getBoundingClientRect().top - (restar || 0);
      var min = ini + Math.round(y / PX / 15) * 15;
      return Math.max(ini, Math.min(min, 24 * 60 - 15));
    }

    cont.querySelectorAll('.td-col').forEach(function (colEl) {
      colEl.addEventListener('dragover', function (ev) {
        if (!arrastrada) return;
        ev.preventDefault();
        ev.dataTransfer.dropEffect = 'move';
        colEl.classList.add('drop-sobre');
      });
      colEl.addEventListener('dragleave', function (ev) {
        if (!colEl.contains(ev.relatedTarget)) colEl.classList.remove('drop-sobre');
      });
      colEl.addEventListener('drop', function (ev) {
        ev.preventDefault();
        colEl.classList.remove('drop-sobre');
        var id = arrastrada || ev.dataTransfer.getData('text/plain');
        arrastrada = null;
        if (!id) return;
        var c = calCitasCache.find(function (x) { return String(x.id) === String(id); });
        if (!c) return;
        var hora = hhmm(minutosDesdeY(colEl, ev.clientY, agarre));
        var bahiaId = colEl.getAttribute('data-bahia-id');
        if (String(c.bahia_id || '') === bahiaId && horaCorta(c.hora_inicio) === hora) return;
        api('/citas/' + id + '/mover', { method: 'PATCH', body: { fecha: calDiaSel, bahia_id: bahiaId ? Number(bahiaId) : null, hora_inicio: hora } })
          .then(function (r) {
            avisar(r && r.cambiaDia && (c.confirmada_cliente || c.respuesta_cliente)
              ? 'Cita movida a las ' + hora + '. Como cambió el horario, avísale de nuevo al cliente.'
              : 'Cita movida a las ' + hora + '.');
            cargarCalendarioSemana();
          })
          .catch(function (e) { avisar(e.message || 'No se pudo mover la cita.', true); cargarCalendarioSemana(); });
      });
      // Click en un espacio vacío: nueva cita a esa hora en ese elevador.
      colEl.addEventListener('click', function (ev) {
        if (ev.target.closest('.cita-chip')) return;
        if (!puedeEditarAgenda()) return;
        var h = hhmm(Math.floor(minutosDesdeY(colEl, ev.clientY, 0) / 30) * 30);
        var bid = colEl.getAttribute('data-bahia-id');
        abrirModalCita('nueva', {
          bahia_id: bid,
          bahia_nombre: colEl.getAttribute('data-bahia-nombre'),
          fecha: calDiaSel,
          hora: h,
        });
      });
    });
  }

  function cargarCalendarioSemana() {
    if (!tieneAcceso('agenda')) return;
    var lunes = calSemanaInicio;
    var domingo = new Date(lunes); domingo.setDate(lunes.getDate() + 6);
    var desde = ymd(lunes), hasta = ymd(domingo);
    document.getElementById('cal-rango-txt').textContent = fechaBonita(desde) + ' al ' + fechaBonita(hasta);

    var cont = document.getElementById('grid-calendario');
    Promise.all([api('/bahias'), api('/citas?desde=' + desde + '&hasta=' + hasta)]).then(function (r) {
      var bahiasList = r[0].filter(function (b) { return b.tipo !== 'espera'; }), citas = r[1];
      var hoyKey = ymd(new Date());
      // Un auto que está AHORA en un elevador siempre se ve en la agenda de hoy, aunque su cita
      // original sea de otro día u hora (ej. cita agendada otro día que se ingresó hoy).
      bahiasList.forEach(function (b) {
        if (!b.cita_id || !b.ingresado_en || !b.vehiculo_id) return;
        var yaHoy = citas.some(function (c) { return String(c.id) === String(b.cita_id) && String(c.fecha).slice(0, 10) === hoyKey; });
        if (yaHoy || (desde > hoyKey || hasta < hoyKey)) return;
        // Si entró otro día, el bloque de hoy arranca a la apertura del taller y dice desde cuándo está.
        var ingD = new Date(b.ingresado_en), otroDia = ymd(ingD) !== hoyKey;
        var aperturaMin = ({ 1: 540, 2: 540, 3: 540, 4: 540, 5: 540, 6: 600 })[new Date().getDay()] || 600;
        var desdeTxt = otroDia ? (['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'][ingD.getDay()] + ' ' + pad2(ingD.getDate()) + '/' + pad2(ingD.getMonth() + 1) + ' ' + horaDeTimestamp(b.ingresado_en)) : '';
        citas = citas.concat([{ id: b.cita_id, bahia_id: b.id, bahia_nombre: b.nombre, fecha: hoyKey, desde_txt: desdeTxt,
          hora_inicio: otroDia ? hhmm(aperturaMin) : horaDeTimestamp(b.ingresado_en), hora_fin: null, nota: b.nota, atrasado: b.atrasado,
          ingresado_en: b.ingresado_en, salida_en: null, listo_en: b.listo_en,
          vehiculo_id: b.vehiculo_id, patente: b.patente, marca: b.marca, modelo: b.modelo, cliente_nombre: b.cliente_nombre }]);
      });
      calCitasCache = citas;
      var diasCorto = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
      var dias = [];
      for (var i = 0; i < 7; i++) {
        var d = new Date(lunes); d.setDate(lunes.getDate() + i);
        dias.push({ key: ymd(d), label: diasCorto[i], num: pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1), hoy: ymd(d) === hoyKey });
      }
      document.getElementById('cal-modo-dia').classList.toggle('activo', calModo === 'dia');
      document.getElementById('cal-modo-semana').classList.toggle('activo', calModo === 'semana');
      if (calModo === 'dia') {
        // El día elegido tiene que estar dentro de la semana que se está viendo.
        if (!dias.some(function (d) { return d.key === calDiaSel; })) calDiaSel = dias[0].key;
        pintarDiaConHoras(cont, bahiasList, citas, dias);
        return;
      }
      cont.className = 'grid-calendario';
      var porBahiaDia = {};
      citas.forEach(function (c) {
        var fkey = String(c.fecha).slice(0, 10);
        var k = c.bahia_id + '|' + fkey;
        (porBahiaDia[k] = porBahiaDia[k] || []).push(c);
      });

      var html = '<div class="cal-esquina"></div>';
      dias.forEach(function (d) {
        html += '<div class="cal-dia-header' + (d.hoy ? ' hoy' : '') + '">' + d.label +
          '<span class="cal-dia-num">' + d.num + '</span></div>';
      });

      bahiasList.forEach(function (b) {
        html += '<div class="cal-bahia-label">' + escapeHtml(b.nombre) + (b.vehiculo_id ? '<small class="cal-ocupa">● ' + escapeHtml(b.patente) + (autoDe(b) ? ' · ' + escapeHtml(autoDe(b)) : '') + '</small>' : '') + '</div>';
        dias.forEach(function (d) {
          var lista = porBahiaDia[b.id + '|' + d.key] || [];
          var chips = lista.map(function (c) {
            var notaPrev = c.nota ? escapeHtml(c.nota) : '';
            return '<button type="button" class="cita-chip' + (c.atrasado ? ' atrasado' : '') + (c.no_show ? ' no-show' : '') + (c.confirmada_cliente ? ' confirmada' : '') + (c.respuesta_cliente === 'no' ? ' atrasado' : '') + (citaSinConfirmar(c) ? ' sin-confirmar' : '') + (c.ingresado_en && !c.salida_en ? ' en-taller' : '') + (c.ingresado_en && c.salida_en ? ' entregado' : '') + '" data-cita-id="' + c.id + '"' + ((c.ingresado_en || c.no_show || !puedeEditarAgenda()) ? '' : ' draggable="true"') + '>' +
              (c.atrasado ? '⚠️ ' : '') + (c.no_show ? '🚫 ' : '') + (c.confirmada_cliente ? '✓ ' : '') + (c.respuesta_cliente === 'no' ? '✗ ' : '') +
              '<span class="cita-hora">' + horaCorta(c.hora_inicio) + (c.hora_fin ? '–' + horaCorta(c.hora_fin) : '') + '</span>' +
              '<span class="cita-patente">' + escapeHtml(c.patente) + '</span>' + autoHtml(c) + (c.ingresado_en && !c.salida_en ? '<span class="cita-estado">● En el taller' + (c.desde_txt ? ' desde ' + c.desde_txt : '') + '</span>' : '') + chipSinConfirmarHtml(c) +
              (notaPrev ? '<span class="cita-nota-prev">' + notaPrev + '</span>' : '') +
              '</button>';
          }).join('');
          html += '<div class="cal-celda' + (d.hoy ? ' hoy-col' : '') + '" data-fecha="' + d.key + '" data-bahia-id="' + b.id + '">' +
            chips +
            (puedeEditarAgenda() ? '<button type="button" class="btn-cal-agregar" data-fecha="' + d.key + '" data-bahia-id="' + b.id + '" data-bahia-nombre="' + escapeHtml(b.nombre) + '">+ Agendar</button>' : '') +
          '</div>';
        });
      });

      cont.innerHTML = html;
      cont.querySelectorAll('.cita-chip').forEach(function (btn) {
        btn.onclick = function () {
          var c = calCitasCache.find(function (x) { return String(x.id) === btn.getAttribute('data-cita-id'); });
          if (c) abrirModalCita('editar', c);
        };
      });
      // Arrastrar una cita a otro elevador o a otro día (solo citas que aún no entraron al taller).
      var citaArrastradaId = null;
      cont.querySelectorAll('.cita-chip[draggable="true"]').forEach(function (chip) {
        chip.addEventListener('dragstart', function (ev) {
          citaArrastradaId = chip.getAttribute('data-cita-id');
          ev.dataTransfer.effectAllowed = 'move';
          try { ev.dataTransfer.setData('text/plain', citaArrastradaId); } catch (e) { /* ignorar */ }
          chip.classList.add('arrastrando');
        });
        chip.addEventListener('dragend', function () {
          citaArrastradaId = null;
          chip.classList.remove('arrastrando');
          cont.querySelectorAll('.cal-celda.drop-sobre').forEach(function (c) { c.classList.remove('drop-sobre'); });
        });
      });
      cont.querySelectorAll('.cal-celda').forEach(function (celda) {
        celda.addEventListener('dragover', function (ev) {
          if (!citaArrastradaId) return;
          ev.preventDefault();
          ev.dataTransfer.dropEffect = 'move';
          celda.classList.add('drop-sobre');
        });
        celda.addEventListener('dragleave', function (ev) {
          if (!celda.contains(ev.relatedTarget)) celda.classList.remove('drop-sobre');
        });
        celda.addEventListener('drop', function (ev) {
          ev.preventDefault();
          celda.classList.remove('drop-sobre');
          var id = citaArrastradaId || ev.dataTransfer.getData('text/plain');
          citaArrastradaId = null;
          if (!id) return;
          var c = calCitasCache.find(function (x) { return String(x.id) === String(id); });
          var fecha = celda.getAttribute('data-fecha');
          var bahiaId = celda.getAttribute('data-bahia-id');
          if (!c) return;
          if (String(c.fecha).slice(0, 10) === fecha && String(c.bahia_id) === String(bahiaId)) return;
          api('/citas/' + id + '/mover', { method: 'PATCH', body: { fecha: fecha, bahia_id: Number(bahiaId) } })
            .then(function (r) {
              avisar(r && r.cambiaDia && (c.confirmada_cliente || c.respuesta_cliente)
                ? 'Cita movida. Como cambió el día, avísale de nuevo al cliente.'
                : 'Cita movida.');
              cargarCalendarioSemana();
            })
            .catch(function (e) { avisar(e.message || 'No se pudo mover la cita.', true); cargarCalendarioSemana(); });
        });
      });
      cont.querySelectorAll('.btn-cal-agregar').forEach(function (btn) {
        btn.onclick = function () {
          // La bahía de esta columna queda como SUGERENCIA (igual que agendar con elevador
          // elegido siempre funcionó) — así la cita aparece de inmediato en esta misma columna
          // del calendario, donde se puede editar/cancelar. El ingreso real a la bahía sigue
          // siendo siempre una acción manual del mecánico, nunca automático por esto.
          abrirModalCita('nueva', {
            bahia_id: btn.getAttribute('data-bahia-id'),
            bahia_nombre: btn.getAttribute('data-bahia-nombre'),
            fecha: btn.getAttribute('data-fecha'),
          });
        };
      });
    }).catch(function (e) {
      cont.innerHTML = '<p class="sin-mant">' + escapeHtml(e.message || 'No se pudo cargar el calendario.') + '</p>';
    });
  }

  function moverDiaSel(dias) {
    var p = calDiaSel.split('-');
    var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    d.setDate(d.getDate() + dias);
    calDiaSel = ymd(d);
  }
  document.getElementById('cal-semana-ant').onclick = function () {
    calSemanaInicio.setDate(calSemanaInicio.getDate() - 7);
    moverDiaSel(-7);
    cargarCalendarioSemana();
  };
  document.getElementById('cal-semana-sig').onclick = function () {
    calSemanaInicio.setDate(calSemanaInicio.getDate() + 7);
    moverDiaSel(7);
    cargarCalendarioSemana();
  };
  document.getElementById('cal-semana-hoy').onclick = function () {
    calSemanaInicio = lunesDeSemana(new Date());
    calDiaSel = ymd(new Date());
    cargarCalendarioSemana();
  };
  function elegirModoCal(modo) {
    calModo = modo;
    try { localStorage.setItem('nacar_cal_modo', modo); } catch (e) { /* ignorar */ }
    cargarCalendarioSemana();
  }
  document.getElementById('cal-modo-dia').onclick = function () { elegirModoCal('dia'); };
  document.getElementById('cal-modo-semana').onclick = function () { elegirModoCal('semana'); };

  // ---------- Estado del auto en el taller (frenos/discos + checklist de tareas) ----------
  var tallerEstado = null; // estado de la cita actualmente abierta en el modal, o null
  var tallerVehiculo = null; // datos del vehículo/cliente de esa cita, para el informe impreso

  var TAREAS_CATALOGO = [
    'Mantención de aceite', 'Filtro de aceite', 'Filtro de aire', 'Filtro de polen', 'Filtro de combustible',
    'Revisión frenos', 'Cambiar frenos delanteros', 'Cambiar frenos traseros', 'Revisión de neumáticos',
    'Alineación', 'Balanceo', 'Desmontaje',
    'Cambio neumáticos', 'Rotación de neumáticos',
    'Recarga A/C', 'Bujías',
    'Aceite caja', 'Aceite diferencial', 'Cambio de coolant', 'Cambio líquido de frenos',
    'Scanner', 'Simulador de camino', 'Revisión tren delantero', 'Reparación tren delantero', 'Revisión tren trasero',
    'Revisión de niveles', 'Luces', 'Test de fuga', 'Reparación eléctrica', 'Rectificado',
    'Embrague', 'Diagnóstico embrague',
    'Otro',
  ];
  var TAREAS_DIAGNOSTICO = ['Simulador de camino', 'Revisión tren delantero', 'Revisión tren trasero', 'Diagnóstico embrague'];
  // ----- Tren delantero y ruedas -----
  var PIEZAS_TREN = [['cazoletas', 'Cazoletas'], ['amortiguadores', 'Amortiguadores'], ['bieletas', 'Bieletas'],
    ['buje_estab', 'Buje de barra estabilizadora'], ['terminales', 'Terminales de dirección'], ['axiales', 'Axiales de dirección']];
  var ESTADOS_PIEZA = [['bien', 'Bien'], ['desgaste', 'Desgaste'], ['cambiar', 'Cambiar']];
  var RUEDAS = [['di', 'Delantera izquierda'], ['dd', 'Delantera derecha'], ['ti', 'Trasera izquierda'], ['td', 'Trasera derecha']];
  var TAREAS_CON_RUEDAS = ['Balanceo', 'Desmontaje'];
  // Revisión de niveles (16-dic-2026): por cada líquido, una barra entre MIN y MAX (cantidad) y una
  // foto de la medición con la máquina (calidad). Se guarda en la tarea: t.niveles[k] = { pct, foto }.
  var NIVELES = [['coolant', 'Coolant (refrigerante)'], ['frenos', 'Líquido de frenos'], ['aceite', 'Aceite de motor'],
    ['direccion', 'Líquido de dirección'], ['limpia', 'Agua limpiaparabrisas']];
  function nombreNivel(k) { var r = NIVELES.filter(function (p) { return p[0] === k; })[0]; return r ? r[1] : k; }
  function labelNivelPct(v) {
    if (v === '' || v === null || v === undefined) return 'Sin registrar — mueve la barra';
    v = Number(v);
    if (v < 10) return 'Bajo el mínimo: rellenar';
    if (v < 30) return 'Cerca del mínimo';
    if (v > 95) return 'En el máximo';
    return 'Nivel normal';
  }
  function renderNivelesTarea(t, tIdx) {
    var n = t.niveles || {};
    return '<div class="tarea-diagnostico"><label>Nivel de cada líquido (barra entre MIN y MAX) y foto de la medición</label>' +
      NIVELES.map(function (p) {
        var d = n[p[0]] || {};
        var hay = !(d.pct === '' || d.pct === null || d.pct === undefined);
        return '<div class="nivel-bloque">' +
          '<div class="freno-header"><span>' + escapeHtml(p[1]) + '</span><span class="freno-pct" id="niv-pct-' + tIdx + '-' + p[0] + '">' + (hay ? d.pct + '%' : '—') + '</span></div>' +
          '<input type="range" min="0" max="100" step="5" value="' + (hay ? Number(d.pct) : 50) + '" class="freno-slider nivel-slider' + (hay ? '' : ' sin-registrar') + '" data-nivel="' + p[0] + '" data-tarea-idx="' + tIdx + '" />' +
          '<div class="nivel-minmax"><span>MIN</span><span>MAX</span></div>' +
          '<p class="freno-label" id="niv-label-' + tIdx + '-' + p[0] + '">' + escapeHtml(labelNivelPct(hay ? d.pct : null)) + '</p>' +
          (d.foto
            ? '<div class="foto-mini grande"><img src="' + d.foto + '" alt="Foto ' + escapeHtml(p[1]) + '" /><button type="button" class="foto-mini-eliminar" data-nivel-foto-quitar="' + p[0] + '" data-tarea-idx="' + tIdx + '" aria-label="Quitar foto">×</button></div>'
            : '<label class="foto-agregar-btn ancha">📷 Foto de la medición<input type="file" accept="image/*" data-nivel-foto="' + p[0] + '" data-tarea-idx="' + tIdx + '" style="display:none" /></label>') +
        '</div>';
      }).join('') + '</div>';
  }
  function nombrePieza(k) { var r = PIEZAS_TREN.filter(function (p) { return p[0] === k; })[0]; return r ? r[1] : k; }
  function nombreRueda(k) { var r = RUEDAS.filter(function (p) { return p[0] === k; })[0]; return r ? r[1].toLowerCase() : k; }
  // Texto corto con el detalle elegido en una tarea (piezas a cambiar, ruedas), para tarjeta, informe y orden.
  function detalleTarea(t) {
    var out = [];
    if (t.nombre === 'Reparación tren delantero' && (t.piezas || []).length) {
      out.push('Cambiar: ' + PIEZAS_TREN.filter(function (p) { return t.piezas.indexOf(p[0]) !== -1; }).map(function (p) { return p[1].toLowerCase(); }).join(', '));
    }
    if (t.nombre === 'Revisión de niveles' && t.niveles) {
      var ln = NIVELES.filter(function (p) { var d = t.niveles[p[0]]; return d && d.pct !== '' && d.pct !== undefined && d.pct !== null; })
        .map(function (p) { return p[1].split(' (')[0].toLowerCase() + ' ' + t.niveles[p[0]].pct + '%'; });
      if (ln.length) out.push('Niveles: ' + ln.join(', '));
    }
    if (t.nombre === 'Revisión tren delantero' && t.piezasEstado) {
      ESTADOS_PIEZA.slice(1).reverse().forEach(function (e) {
        var l = PIEZAS_TREN.filter(function (p) { return t.piezasEstado[p[0]] === e[0]; }).map(function (p) { return p[1].toLowerCase(); });
        if (l.length) out.push((e[0] === 'cambiar' ? 'Cambiar' : 'Con desgaste') + ': ' + l.join(', '));
      });
    }
    if (TAREAS_CON_RUEDAS.indexOf(t.nombre) !== -1 && (t.ruedas || []).length) {
      out.push('Ruedas: ' + (t.ruedas.length === 4 ? 'las 4' : RUEDAS.filter(function (r) { return t.ruedas.indexOf(r[0]) !== -1; }).map(function (r) { return r[1].toLowerCase(); }).join(', ')));
    }
    return out.join(' · ');
  }
  function renderRuedasSvg(t, tIdx) {
    var sel = t.ruedas || [];
    function rueda(k, x, y) {
      return '<g class="rueda-g" data-rueda="' + k + '" data-tarea-idx="' + tIdx + '" role="button" aria-label="' + nombreRueda(k) + '">' +
        '<rect class="rueda' + (sel.indexOf(k) !== -1 ? ' sel' : '') + '" x="' + x + '" y="' + y + '" width="26" height="52" rx="8"/></g>';
    }
    return '<div class="ruedas-wrap"><label>¿Qué ruedas? Toca las ruedas en el dibujo</label>' +
      '<svg viewBox="0 0 200 270" class="ruedas-svg" aria-label="Auto visto desde arriba">' +
        '<text x="100" y="12" text-anchor="middle" class="ruedas-txt">ADELANTE</text>' +
        '<rect x="42" y="22" width="116" height="238" rx="38" class="auto-cuerpo"/>' +
        '<rect x="58" y="62" width="84" height="40" rx="10" class="auto-vidrio"/>' +
        '<rect x="62" y="170" width="76" height="30" rx="10" class="auto-vidrio"/>' +
        rueda('di', 10, 48) + rueda('dd', 164, 48) + rueda('ti', 10, 170) + rueda('td', 164, 170) +
      '</svg>' +
      '<button type="button" class="btn-texto" data-ruedas-todas="1" data-tarea-idx="' + tIdx + '">' + (sel.length === 4 ? 'Quitar todas' : 'Seleccionar las 4') + '</button></div>';
  }
  function renderPiezasTren(t, tIdx) {
    if (t.nombre === 'Reparación tren delantero') {
      var elegidas = t.piezas || [];
      return '<div class="tarea-diagnostico"><label>¿Qué se va a cambiar? (puedes elegir varias)</label><div class="tareas-chips">' +
        PIEZAS_TREN.map(function (p) {
          var on = elegidas.indexOf(p[0]) !== -1;
          return '<button type="button" class="chip-tarea' + (on ? ' chip-tarea-activo' : '') + '" data-pieza-toggle="' + p[0] + '" data-tarea-idx="' + tIdx + '">' + (on ? '✓ ' : '+ ') + escapeHtml(p[1]) + '</button>';
        }).join('') + '</div></div>';
    }
    if (t.nombre === 'Revisión tren delantero') {
      var est = t.piezasEstado || {};
      return '<div class="tarea-diagnostico"><label>Estado de cada pieza</label>' +
        PIEZAS_TREN.map(function (p) {
          return '<div class="pieza-fila"><span class="pieza-nombre">' + escapeHtml(p[1]) + '</span><div class="pieza-op">' +
            ESTADOS_PIEZA.map(function (e) {
              return '<button type="button" class="pieza-btn pieza-' + e[0] + (est[p[0]] === e[0] ? ' sel' : '') + '" data-pieza-estado="' + p[0] + '" data-valor="' + e[0] + '" data-tarea-idx="' + tIdx + '">' + e[1] + '</button>';
            }).join('') + '</div></div>';
        }).join('') + '</div>';
    }
    return '';
  }
  // "Revisión frenos" (16-dic-2026) mide delanteros + traseros. Los nombres antiguos de citas ya
  // guardadas siguen funcionando: "Frenos" = ambos; "Frenos delanteros"/"Frenos traseros" = ese lado.
  // "Cambiar frenos delanteros/traseros" son solo el trabajo a realizar (no abren la medición).
  function esTareaFrenos(n) { return n === 'Revisión frenos' || n === 'Frenos' || n === 'Frenos delanteros' || n === 'Frenos traseros'; }
  function frenosPedidos(tareas) {
    var t = tareas || [];
    var viejo = t.some(function (x) { return x.nombre === 'Frenos' || x.nombre === 'Revisión frenos'; });
    return {
      del: viejo || t.some(function (x) { return x.nombre === 'Frenos delanteros'; }),
      tra: viejo || t.some(function (x) { return x.nombre === 'Frenos traseros'; }),
    };
  }
  var NEUMATICOS_POS = [['di', 'Delantero izquierdo'], ['dd', 'Delantero derecho'], ['ti', 'Trasero izquierdo'], ['td', 'Trasero derecho']];
  function tareaNeumaticos(tareas) {
    return (tareas || []).filter(function (x) { return x.nombre === 'Revisión de neumáticos'; })[0] || null;
  }
  function renderNeumaticosTaller() {
    var t = tareaNeumaticos(tallerEstado.tareas);
    if (!t) return '';
    var n = t.neumaticos || {};
    var html = '<p class="campo-label-suelto" style="margin-top:14px">Neumáticos — % de vida útil</p>';
    NEUMATICOS_POS.forEach(function (p) {
      var v = n[p[0]];
      var hay = !(v === '' || v === null || v === undefined);
      html += '<div class="freno-bloque">' +
        '<div class="freno-header"><span>' + p[1] + '</span><span class="freno-pct" id="neu-pct-' + p[0] + '">' + (hay ? v + '%' : '—') + '</span></div>' +
        '<input type="range" min="0" max="100" step="5" value="' + (hay ? Number(v) : 100) + '" class="freno-slider neu-slider" data-neu="' + p[0] + '" />' +
        '<p class="freno-label" id="neu-label-' + p[0] + '">' + escapeHtml(hay ? labelPastillaPct(v) : 'Sin registrar — mueve la barra') + '</p>' +
      '</div>';
    });
    return html;
  }
  function requiereDiagnostico(nombre) { return TAREAS_DIAGNOSTICO.indexOf(nombre) !== -1; }

  // Escala de 4 tramos (28-oct-2026, segunda ronda): <40% Cambiar ahora, 40-49% Revisar
  // pronto, 50-69% Buen estado, 70%+ Muy buen estado. Se usa tanto en el label bajo cada
  // slider del editor como en la columna "Estado" del informe impreso (vía filaFreno), para
  // que ambas vistas siempre muestren la misma palabra para el mismo %.
  // Escala de 5 tramos (29-oct-2026, tercera ronda): <20% Cambiar ahora, 20-39% Revisar
  // pronto, 40-59% Mitad de vida, 60-69% Buen estado, 70%+ Muy buen estado.
  function labelPastillaPct(pct) {
    if (pct === '' || pct === null || pct === undefined) return 'Sin registrar';
    pct = Number(pct);
    if (pct >= 70) return 'Muy buen estado';
    if (pct >= 60) return 'Buen estado';
    if (pct >= 40) return 'Mitad de vida';
    if (pct >= 20) return 'Revisar pronto';
    return 'Cambiar ahora';
  }
  function claseChipPct(pct) {
    if (pct === '' || pct === null || pct === undefined) return '';
    pct = Number(pct);
    if (pct >= 20) return '';
    return 'chip-problema';
  }

  // Reduce la foto del celular (varios MB) a ~1280 px JPEG antes de guardarla: así sube rápido
  // incluso con mala señal en el taller y no engorda la base de datos.
  function comprimirFoto(archivo) {
    return new Promise(function (resolve) {
      var lector = new FileReader();
      lector.onerror = function () { resolve(null); };
      lector.onload = function () {
        var img = new Image();
        img.onerror = function () { resolve(null); };
        img.onload = function () {
          var max = 1280, w = img.width, h = img.height;
          var k = Math.min(1, max / Math.max(w, h));
          var cv = document.createElement('canvas');
          cv.width = Math.round(w * k); cv.height = Math.round(h * k);
          cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
          try { resolve(cv.toDataURL('image/jpeg', 0.72)); } catch (e) { resolve(null); }
        };
        img.src = lector.result;
      };
      lector.readAsDataURL(archivo);
    });
  }
  // Control "foto" reutilizable: miniatura con × si ya hay foto, o botón para sacarla/elegirla.
  function renderControlFoto(campo, valor, etiqueta) {
    return '<div class="foto-ctl">' +
      (valor
        ? '<div class="foto-mini grande"><img src="' + valor + '" alt="' + escapeHtml(etiqueta) + '" />' +
          '<button type="button" class="foto-mini-eliminar" data-foto-quitar="' + campo + '" aria-label="Quitar foto">×</button></div>'
        : '<label class="foto-agregar-btn ancha">📷 ' + escapeHtml(etiqueta) +
          '<input type="file" accept="image/*" data-foto-campo="' + campo + '" style="display:none" /></label>') +
    '</div>';
  }
  // Compara el espesor medido con el mínimo: devuelve {texto, nivel: ok|justo|bajo|''}.
  function aNumeroMm(v) { var n = parseFloat(String(v || '').replace(',', '.')); return isNaN(n) ? null : n; }
  function fmtMm(n) { return String(Math.round(n * 100) / 100).replace('.', ','); }
  function textoComparacionDisco(medido, minimo, esTambor) {
    var m = aNumeroMm(medido), mn = aNumeroMm(minimo);
    if (m === null || mn === null) return { texto: '', nivel: '' };
    if (esTambor) {
      // Tambor: el valor grabado es el diámetro MÁXIMO; si lo medido lo alcanza o lo pasa, hay que cambiarlo.
      var margenT = Math.round((mn - m) * 100) / 100;
      if (margenT <= 0) return { texto: 'Sobre el máximo (' + fmtMm(m) + ' mm, máximo ' + fmtMm(mn) + ' mm): hay que cambiarlo.', nivel: 'bajo' };
      if (margenT <= 1) return { texto: 'Casi en el máximo: quedan ' + fmtMm(margenT) + ' mm de margen (máximo ' + fmtMm(mn) + ' mm).', nivel: 'justo' };
      return { texto: 'Dentro de lo permitido: ' + fmtMm(margenT) + ' mm bajo el máximo de ' + fmtMm(mn) + ' mm.', nivel: 'ok' };
    }
    var margen = Math.round((m - mn) * 100) / 100;
    if (margen <= 0) return { texto: 'Bajo el mínimo (' + fmtMm(m) + ' mm, mínimo ' + fmtMm(mn) + ' mm): hay que cambiarlo.', nivel: 'bajo' };
    if (margen <= 1) return { texto: 'Casi en el mínimo: quedan ' + fmtMm(margen) + ' mm de margen (mínimo ' + fmtMm(mn) + ' mm).', nivel: 'justo' };
    return { texto: 'Dentro de lo permitido: ' + fmtMm(margen) + ' mm sobre el mínimo de ' + fmtMm(mn) + ' mm.', nivel: 'ok' };
  }
  function actualizarComparacionDisco(lado) {
    var d = document.getElementById('disco-cmp-' + lado); if (!d) return;
    var r = lado === 'del' ? textoComparacionDisco(tallerEstado.discosDelMm, tallerEstado.discosDelMin) : textoComparacionDisco(tallerEstado.discosTraMm, tallerEstado.discosTraMin, tallerEstado.pastillasTraTipo === 'tambor');
    d.textContent = r.texto; d.className = 'disco-comparacion ' + r.nivel;
  }
  function renderMedidaDisco(lado) {
    var mm = lado === 'del' ? tallerEstado.discosDelMm : tallerEstado.discosTraMm;
    var mn = lado === 'del' ? tallerEstado.discosDelMin : tallerEstado.discosTraMin;
    var foto = lado === 'del' ? tallerEstado.discosDelFoto : tallerEstado.discosTraFoto;
    var esT = lado === 'tra' && tallerEstado.pastillasTraTipo === 'tambor';
    var cmp = textoComparacionDisco(mm, mn, esT);
    return '<div class="disco-medida">' +
      '<label class="disco-mm-lbl">' + (esT ? 'Diámetro medido (mm)' : 'Espesor medido (mm)') +
        '<input type="text" inputmode="decimal" class="disco-mm" data-mm="' + lado + '" value="' + escapeHtml(mm || '') + '" placeholder="' + (esT ? 'ej. 230,5' : 'ej. 22,5') + '" /></label>' +
      '<label class="disco-mm-lbl">' + (esT ? 'Diámetro máximo del tambor (mm) <small>(viene grabado en el tambor)</small>' : 'Espesor mínimo del disco (mm) <small>(viene grabado en el disco)</small>') +
        '<input type="text" inputmode="decimal" class="disco-mm" data-mm-min="' + lado + '" value="' + escapeHtml(mn || '') + '" placeholder="' + (esT ? 'ej. 231,0' : 'ej. 20,0') + '" /></label>' +
      '<div class="disco-comparacion ' + cmp.nivel + '" id="disco-cmp-' + lado + '">' + escapeHtml(cmp.texto) + '</div>' +
      renderControlFoto(lado === 'del' ? 'discosDel' : 'discosTra', foto, esT ? 'Foto del tambor' : 'Foto del disco') +
    '</div>';
  }

  function renderBloqueFreno(inputId, pctId, labelId, titulo, valor, bloqueado, labelOverride, campo) {
    var val = (valor === '' || valor === null || valor === undefined) ? 100 : Number(valor);
    var labelTxt = bloqueado ? 'Bloqueado por defecto' : (labelOverride || labelPastillaPct(valor));
    return '<div class="freno-bloque">' +
      '<div class="freno-header"><span>' + escapeHtml(titulo) + '</span><span class="freno-pct" id="' + pctId + '">' + (bloqueado ? '—' : (val + '%')) + '</span></div>' +
      '<input type="range" min="0" max="100" step="10" id="' + inputId + '" value="' + val + '"' + (bloqueado ? ' disabled' : '') +
        ' data-pct-id="' + pctId + '" data-label-id="' + labelId + '" data-campo="' + campo + '" class="freno-slider" />' +
      '<p class="freno-label" id="' + labelId + '">' + escapeHtml(labelTxt) + '</p>' +
    '</div>';
  }
  function renderBotonRectificar(lado, activo) {
    return '<button type="button" class="btn-texto disco-rectificar-btn' + (activo ? ' disco-rectificar-activo' : '') + '" data-toggle-rectificar="' + lado + '">' +
      (activo ? '✓ Se rectifica (no se cambia)' : 'Rectificar en vez de cambiar') + '</button>';
  }
  // Sensor de desgaste + reemplazar (29-oct-2026): solo para pastillas/balatas (no discos/tambor),
  // a pedido del usuario — es información aparte del % de vida útil, no lo reemplaza.
  function renderSensorYReemplazo(lado, tieneSensor, reemplazar) {
    return '<div class="freno-extra">' +
      '<div class="toggle-grupo toggle-grupo-chico">' +
        '<span class="campo-label-suelto" style="margin:0 8px 0 0">¿Tiene sensor?</span>' +
        '<button type="button" class="toggle-opt' + (!tieneSensor ? ' activo' : '') + '" data-sensor="' + lado + '" data-valor="0">No</button>' +
        '<button type="button" class="toggle-opt' + (tieneSensor ? ' activo' : '') + '" data-sensor="' + lado + '" data-valor="1">Sí</button>' +
      '</div>' +
      '<div class="toggle-grupo toggle-grupo-chico">' +
        '<span class="campo-label-suelto" style="margin:0 8px 0 0">¿Para el cambio?</span>' +
        '<button type="button" class="toggle-opt' + (!reemplazar ? ' activo' : '') + '" data-reemplazar="' + lado + '" data-valor="0">No reemplazar</button>' +
        '<button type="button" class="toggle-opt' + (reemplazar ? ' activo' : '') + '" data-reemplazar="' + lado + '" data-valor="1">Reemplazar</button>' +
      '</div>' +
    '</div>';
  }

  function renderFrenosTaller() {
    var fp = frenosPedidos(tallerEstado.tareas);
    if (!fp.del && !fp.tra) return renderNeumaticosTaller();
    var esTambor = tallerEstado.pastillasTraTipo === 'tambor';
    var nombreTrasero = esTambor ? 'Balatas traseras' : 'Pastillas traseras';
    // El segundo bloque trasero es "Discos traseros" con pastillas, o "Tambor trasero" con
    // balatas — en ambos casos se puede poner el % de vida útil normalmente (29-oct-2026,
    // corregido a pedido del usuario: antes, elegir "Balatas/tambor" bloqueaba por defecto el
    // % de ambos campos traseros y había que desbloquearlo aparte — ahora siempre se puede).
    var nombreDiscoTambor = esTambor ? 'Tambor trasero' : 'Discos traseros';
    var html = '<p class="campo-label-suelto">Estado de frenos</p>';
    if (fp.del) {
    html += renderBloqueFreno('taller-pastillas-del', 'taller-del-pct', 'taller-del-label', 'Pastillas delanteras', tallerEstado.pastillasDel, false, '', 'pastillasDel');
    html += renderSensorYReemplazo('del', tallerEstado.pastillasDelSensor, tallerEstado.pastillasDelReemplazar);
    html += renderBloqueFreno('taller-discos-del', 'taller-disco-del-pct', 'taller-disco-del-label', 'Discos delanteros', tallerEstado.discosDel, false, tallerEstado.discosDelRectificar ? 'Se rectifica (no se cambia)' : '', 'discosDel');
    html += renderBotonRectificar('del', tallerEstado.discosDelRectificar);
    html += renderMedidaDisco('del');
    }
    if (fp.tra) {
    html += '<p class="campo-label-suelto" style="margin-top:12px">Tipo de freno trasero</p>' +
      '<div class="toggle-grupo">' +
        '<button type="button" class="toggle-opt' + (!esTambor ? ' activo' : '') + '" data-tipo-tra="pastillas">Pastillas traseras</button>' +
        '<button type="button" class="toggle-opt' + (esTambor ? ' activo' : '') + '" data-tipo-tra="tambor">Balatas / tambor</button>' +
      '</div>';
    html += renderBloqueFreno('taller-pastillas-tra', 'taller-tra-pct', 'taller-tra-label', nombreTrasero, tallerEstado.pastillasTra, false, '', 'pastillasTra');
    html += renderSensorYReemplazo('tra', tallerEstado.pastillasTraSensor, tallerEstado.pastillasTraReemplazar);
    html += renderBloqueFreno('taller-discos-tra', 'taller-disco-tra-pct', 'taller-disco-tra-label', nombreDiscoTambor, tallerEstado.discosTra, false, tallerEstado.discosTraRectificar ? 'Se rectifica (no se cambia)' : '', 'discosTra');
    html += renderBotonRectificar('tra', tallerEstado.discosTraRectificar);
    html += renderMedidaDisco('tra');
    }
    return html + renderNeumaticosTaller();
  }

  function renderTareasChipsTaller() {
    // Trabajos que ya no están en el catálogo (ej. el antiguo "Frenos") siguen apareciendo para poder sacarlos.
    var extra = (tallerEstado.tareas || []).map(function (x) { return x.nombre; })
      .filter(function (n, i, a) { return TAREAS_CATALOGO.indexOf(n) === -1 && a.indexOf(n) === i; });
    return TAREAS_CATALOGO.concat(extra).map(function (t) {
      var activa = (tallerEstado.tareas || []).some(function (x) { return x.nombre === t; });
      return '<button type="button" class="chip-tarea' + (activa ? ' chip-tarea-activo' : '') + '" data-agregar-tarea="' + escapeHtml(t) + '">' + (activa ? '✓ ' : '+ ') + escapeHtml(t) + '</button>';
    }).join('');
  }

  function renderTareaItemTaller(t, tIdx) {
    var necesitaDiag = requiereDiagnostico(t.nombre);
    var faltaDiag = necesitaDiag && !t.diagnostico && !(t.piezasEstado && Object.keys(t.piezasEstado).length);
    var bloque =
      '<div class="tarea-item">' +
        '<div class="tarea-nombre">' + escapeHtml(t.nombre) + (faltaDiag ? ' <span class="tarea-alerta">⚠ falta diagnóstico</span>' : '') + (t.estado === 'no_realizado' ? '<small class="tarea-motivo">No se pudo: ' + escapeHtml(t.motivo || 'sin motivo') + '</small>' : '') + '</div>' +
        '<div class="tarea-acciones">' +
          '<button type="button" class="tarea-estado-btn tarea-solo-taller' + (t.estado === 'realizado' ? ' tarea-estado-realizado' : '') + (t.estado === 'no_realizado' ? ' tarea-estado-no' : '') + '" data-toggle-tarea-estado="1" data-tarea-idx="' + tIdx + '">' + (t.estado === 'realizado' ? '✓ Realizado' : (t.estado === 'no_realizado' ? '✕ No se pudo' : 'Pendiente')) + '</button>' +
          '<button type="button" class="tarea-vis-btn tarea-solo-taller" data-toggle-tarea-vis="1" data-tarea-idx="' + tIdx + '">' + (t.visibilidad === 'cliente' ? 'Visible cliente' : 'Interno') + '</button>' +
          '<button type="button" class="btn-texto" data-eliminar-tarea="1" data-tarea-idx="' + tIdx + '">✕</button>' +
        '</div>' +
      '</div>';
    bloque += renderPiezasTren(t, tIdx);
    if (t.nombre === 'Revisión de niveles') bloque += renderNivelesTarea(t, tIdx);
    if (TAREAS_CON_RUEDAS.indexOf(t.nombre) !== -1) bloque += '<div class="tarea-diagnostico">' + renderRuedasSvg(t, tIdx) + '</div>';
    var fotos = t.fotos || [];
    var miniaturas = fotos.map(function (src, fIdx) {
      return '<div class="foto-mini"><img src="' + src + '" alt="Foto ' + (fIdx + 1) + '" />' +
        '<button type="button" class="foto-mini-eliminar" data-eliminar-foto="1" data-tarea-idx="' + tIdx + '" data-foto-idx="' + fIdx + '">✕</button></div>';
    }).join('');
    var inputFotos = '<label class="foto-agregar-btn">+ Agregar foto<input type="file" accept="image/*" multiple data-foto-input="1" data-tarea-idx="' + tIdx + '" hidden /></label>';
    if (necesitaDiag) {
      bloque += '<div class="tarea-diagnostico">' +
        '<label>Diagnóstico de ' + escapeHtml(t.nombre) + '</label>' +
        '<textarea rows="2" placeholder="Qué se encontró y qué se recomienda..." data-diagnostico="1" data-tarea-idx="' + tIdx + '">' + escapeHtml(t.diagnostico || '') + '</textarea>' +
        '<label style="margin-top:8px">' + (t.nombre === 'Revisión tren delantero' ? 'Fotos del tren delantero (agrega todas las que necesites; salen en el informe)' : 'Fotos de los problemas encontrados (puedes agregar varias; salen en el informe)') + '</label>' +
        '<div class="fotos-grid">' + miniaturas + inputFotos + '</div>' +
      '</div>';
    } else {
      // Cualquier otro servicio: el mecánico puede dejar observaciones y una o varias fotos (salen en el informe).
      var hayObs = !!(t.diagnostico || fotos.length);
      bloque += '<details class="tarea-obs"' + (hayObs ? ' open' : '') + '>' +
        '<summary>📷 Observaciones y fotos' + (fotos.length ? ' (' + fotos.length + ')' : '') + ' <small>opcional</small></summary>' +
        '<div class="tarea-diagnostico">' +
          '<textarea rows="2" placeholder="Algo que notaste o que el cliente debería saber..." data-diagnostico="1" data-tarea-idx="' + tIdx + '">' + escapeHtml(t.diagnostico || '') + '</textarea>' +
          '<div class="fotos-grid">' + miniaturas + inputFotos + '</div>' +
        '</div></details>';
    }
    return bloque;
  }

  function renderTareasListaTaller() {
    var tareas = tallerEstado.tareas || [];
    if (!tareas.length) return '<p class="sin-mant">No se solicitó ninguna tarea al recibir este vehículo.</p>';
    return tareas.map(renderTareaItemTaller).join('');
  }

  function renderTallerEstado() {
    document.getElementById('taller-km').value = tallerEstado.kilometraje || '';
    document.getElementById('taller-tablero-wrap').innerHTML = '<p class="campo-label-suelto">Foto del tablero (testigos encendidos, opcional)</p>' + renderControlFoto('tablero', tallerEstado.fotoTablero, 'Foto del tablero');
    document.getElementById('taller-tareas-chips').innerHTML = renderTareasChipsTaller();
    document.getElementById('taller-frenos-wrap').innerHTML = renderFrenosTaller();
    document.getElementById('taller-tareas-lista').innerHTML = renderTareasListaTaller();
    document.getElementById('taller-estado-general').value = tallerEstado.estadoGeneral || '';
    document.getElementById('taller-nota-estado').value = tallerEstado.notaEstado || '';
    ligarEventosTaller();
  }

  function ligarEventosTaller() {
    // espesor mínimo de los discos (para comparar con el medido)
    document.querySelectorAll('#taller-estado-wrap input[data-mm-min]').forEach(function (el) {
      el.onblur = function () {
        var txt = el.value.trim().replace(',', '.');
        el.value = txt;
        var lado = el.getAttribute('data-mm-min');
        tallerEstado[lado === 'del' ? 'discosDelMin' : 'discosTraMin'] = txt;
        actualizarComparacionDisco(lado);
        guardarEstadoTaller(false);
      };
    });
    // mm de espesor de los discos
    document.querySelectorAll('#taller-estado-wrap input[data-mm]').forEach(function (el) {
      el.onblur = function () {
        var mmTxt = el.value.trim().replace(',', '.');
        el.value = mmTxt;
        tallerEstado[el.getAttribute('data-mm') === 'del' ? 'discosDelMm' : 'discosTraMm'] = mmTxt;
        actualizarComparacionDisco(el.getAttribute('data-mm'));
        guardarEstadoTaller(false);
      };
    });
    // fotos (discos y tablero): se comprimen y se guardan al tiro
    var PROP_FOTO = { discosDel: 'discosDelFoto', discosTra: 'discosTraFoto', tablero: 'fotoTablero' };
    function guardarFoto(campo, valor) {
      return api('/citas/' + tallerEstado.citaId + '/foto', { method: 'PATCH', body: { campo: campo, valor: valor } })
        .then(function () { tallerEstado[PROP_FOTO[campo]] = valor || ''; renderTallerEstado(); })
        .catch(function (e) { avisar(e.message || 'No se pudo guardar la foto.', true); });
    }
    document.querySelectorAll('#taller-estado-wrap input[data-foto-campo]').forEach(function (el) {
      el.onchange = function () {
        var archivo = el.files && el.files[0];
        if (!archivo) return;
        var campo = el.getAttribute('data-foto-campo');
        avisar('Guardando foto…');
        comprimirFoto(archivo).then(function (src) {
          if (!src) { avisar('No se pudo leer la foto.', true); return; }
          return guardarFoto(campo, src);
        });
      };
    });
    document.querySelectorAll('#taller-estado-wrap [data-foto-quitar]').forEach(function (b) {
      b.onclick = function () { guardarFoto(b.getAttribute('data-foto-quitar'), null); };
    });
    document.querySelectorAll('#taller-tareas-chips [data-agregar-tarea]').forEach(function (b) {
      b.onclick = function () {
        var nombre = b.getAttribute('data-agregar-tarea');
        tallerEstado.tareas = tallerEstado.tareas || [];
        var idx = -1;
        tallerEstado.tareas.forEach(function (t, i) { if (idx < 0 && t.nombre === nombre) idx = i; });
        if (idx < 0) {
          tallerEstado.tareas.push({ nombre: nombre, estado: 'pendiente', visibilidad: 'interno', diagnostico: '', fotos: [] });
        } else {
          // Tocar un trabajo ya marcado lo saca de la orden (por si se marcó por error).
          var t0 = tallerEstado.tareas[idx];
          var conDatos = t0.diagnostico || (t0.fotos && t0.fotos.length) || (t0.neumaticos && Object.keys(t0.neumaticos).length) || (t0.niveles && Object.keys(t0.niveles).length);
          if (conDatos && !window.confirm('"' + nombre + '" ya tiene datos cargados (diagnóstico, fotos o %). ¿Sacarlo de la orden igual?')) return;
          tallerEstado.tareas.splice(idx, 1);
        }
        guardarEstadoTaller(true);
      };
    });
    document.querySelectorAll('#taller-frenos-wrap .neu-slider').forEach(function (el) {
      var pos = el.getAttribute('data-neu');
      el.oninput = function () {
        document.getElementById('neu-pct-' + pos).textContent = el.value + '%';
        document.getElementById('neu-label-' + pos).textContent = labelPastillaPct(el.value);
      };
      el.onchange = function () {
        var t = tareaNeumaticos(tallerEstado.tareas);
        if (!t) return;
        t.neumaticos = t.neumaticos || {};
        t.neumaticos[pos] = el.value;
        guardarEstadoTaller(false);
      };
    });
    document.querySelectorAll('#taller-frenos-wrap .freno-slider:not(.neu-slider)').forEach(function (el) {
      el.oninput = function () {
        var pctEl = document.getElementById(el.getAttribute('data-pct-id'));
        var labelEl = document.getElementById(el.getAttribute('data-label-id'));
        if (pctEl) pctEl.textContent = el.value + '%';
        if (labelEl) labelEl.textContent = labelPastillaPct(el.value);
      };
      el.onchange = function () {
        var campo = el.getAttribute('data-campo');
        if (campo) tallerEstado[campo] = el.value;
        guardarEstadoTaller(false);
      };
    });
    document.querySelectorAll('#taller-frenos-wrap [data-tipo-tra]').forEach(function (b) {
      b.onclick = function () {
        tallerEstado.pastillasTraTipo = b.getAttribute('data-tipo-tra');
        guardarEstadoTaller(true);
      };
    });
    document.querySelectorAll('#taller-frenos-wrap [data-toggle-rectificar]').forEach(function (b) {
      b.onclick = function () {
        var lado = b.getAttribute('data-toggle-rectificar');
        if (lado === 'del') tallerEstado.discosDelRectificar = !tallerEstado.discosDelRectificar;
        else tallerEstado.discosTraRectificar = !tallerEstado.discosTraRectificar;
        guardarEstadoTaller(true);
      };
    });
    document.querySelectorAll('#taller-frenos-wrap [data-sensor]').forEach(function (b) {
      b.onclick = function () {
        var lado = b.getAttribute('data-sensor');
        var valor = b.getAttribute('data-valor') === '1';
        if (lado === 'del') tallerEstado.pastillasDelSensor = valor;
        else tallerEstado.pastillasTraSensor = valor;
        guardarEstadoTaller(true);
      };
    });
    document.querySelectorAll('#taller-frenos-wrap [data-reemplazar]').forEach(function (b) {
      b.onclick = function () {
        var lado = b.getAttribute('data-reemplazar');
        var valor = b.getAttribute('data-valor') === '1';
        if (lado === 'del') tallerEstado.pastillasDelReemplazar = valor;
        else tallerEstado.pastillasTraReemplazar = valor;
        guardarEstadoTaller(true);
      };
    });
    document.querySelectorAll('#taller-tareas-lista [data-toggle-tarea-estado]').forEach(function (b) {
      b.onclick = function () {
        var t = tallerEstado.tareas[Number(b.getAttribute('data-tarea-idx'))];
        if (!t) return;
        // Pendiente → Realizado → No se pudo (pide el motivo) → Pendiente
        if (t.estado === 'realizado') {
          pedirMotivoNoRealizado(t.nombre, function (motivo) { t.estado = 'no_realizado'; t.motivo = motivo; guardarEstadoTaller(true); });
          return;
        }
        t.estado = (t.estado === 'no_realizado') ? 'pendiente' : 'realizado';
        if (t.estado !== 'no_realizado') delete t.motivo;
        guardarEstadoTaller(true);
      };
    });
    document.querySelectorAll('#taller-tareas-lista [data-toggle-tarea-vis]').forEach(function (b) {
      b.onclick = function () {
        var t = tallerEstado.tareas[Number(b.getAttribute('data-tarea-idx'))];
        if (!t) return;
        t.visibilidad = (t.visibilidad === 'cliente') ? 'interno' : 'cliente';
        guardarEstadoTaller(true);
      };
    });
    document.querySelectorAll('#taller-tareas-lista [data-eliminar-tarea]').forEach(function (b) {
      b.onclick = function () {
        tallerEstado.tareas.splice(Number(b.getAttribute('data-tarea-idx')), 1);
        guardarEstadoTaller(true);
      };
    });
    document.querySelectorAll('#taller-tareas-lista textarea[data-diagnostico]').forEach(function (el) {
      el.onblur = function () {
        var t = tallerEstado.tareas[Number(el.getAttribute('data-tarea-idx'))];
        if (!t) return;
        t.diagnostico = el.value.trim();
        guardarEstadoTaller(false);
      };
    });
    document.querySelectorAll('#taller-tareas-lista input[data-foto-input]').forEach(function (el) {
      el.onchange = function () {
        var tIdx = Number(el.getAttribute('data-tarea-idx'));
        var archivos = Array.prototype.slice.call(el.files || []);
        if (!archivos.length) return;
        Promise.all(archivos.map(comprimirFoto)).then(function (resultados) {
          var t = tallerEstado.tareas[tIdx];
          if (!t) return;
          t.fotos = t.fotos || [];
          resultados.forEach(function (src) { if (src) t.fotos.push(src); });
          guardarEstadoTaller(true);
        });
      };
    });
    document.querySelectorAll('#taller-tareas-lista .nivel-slider').forEach(function (el) {
      var k = el.getAttribute('data-nivel'), ti = el.getAttribute('data-tarea-idx');
      el.oninput = function () {
        document.getElementById('niv-pct-' + ti + '-' + k).textContent = el.value + '%';
        document.getElementById('niv-label-' + ti + '-' + k).textContent = labelNivelPct(el.value);
        el.classList.remove('sin-registrar');
      };
      el.onchange = function () {
        var t = tallerEstado.tareas[Number(ti)]; if (!t) return;
        t.niveles = t.niveles || {}; t.niveles[k] = t.niveles[k] || {};
        t.niveles[k].pct = el.value;
        guardarEstadoTaller(false);
      };
    });
    document.querySelectorAll('#taller-tareas-lista input[data-nivel-foto]').forEach(function (el) {
      el.onchange = function () {
        var t = tallerEstado.tareas[Number(el.getAttribute('data-tarea-idx'))]; var k = el.getAttribute('data-nivel-foto');
        if (!t || !el.files || !el.files[0]) return;
        comprimirFoto(el.files[0]).then(function (src) {
          if (!src) return;
          t.niveles = t.niveles || {}; t.niveles[k] = t.niveles[k] || {};
          t.niveles[k].foto = src;
          guardarEstadoTaller(true);
        });
      };
    });
    document.querySelectorAll('#taller-tareas-lista [data-nivel-foto-quitar]').forEach(function (b) {
      b.onclick = function () {
        var t = tallerEstado.tareas[Number(b.getAttribute('data-tarea-idx'))]; var k = b.getAttribute('data-nivel-foto-quitar');
        if (!t || !t.niveles || !t.niveles[k]) return;
        delete t.niveles[k].foto;
        guardarEstadoTaller(true);
      };
    });
    document.querySelectorAll('#taller-tareas-lista [data-pieza-toggle]').forEach(function (b) {
      b.onclick = function () {
        var t = tallerEstado.tareas[Number(b.getAttribute('data-tarea-idx'))]; if (!t) return;
        var k = b.getAttribute('data-pieza-toggle'); t.piezas = t.piezas || [];
        var i = t.piezas.indexOf(k); if (i >= 0) t.piezas.splice(i, 1); else t.piezas.push(k);
        guardarEstadoTaller(true);
      };
    });
    document.querySelectorAll('#taller-tareas-lista [data-pieza-estado]').forEach(function (b) {
      b.onclick = function () {
        var t = tallerEstado.tareas[Number(b.getAttribute('data-tarea-idx'))]; if (!t) return;
        t.piezasEstado = t.piezasEstado || {};
        var k = b.getAttribute('data-pieza-estado'), v = b.getAttribute('data-valor');
        if (t.piezasEstado[k] === v) delete t.piezasEstado[k]; else t.piezasEstado[k] = v;
        guardarEstadoTaller(true);
      };
    });
    document.querySelectorAll('#taller-tareas-lista [data-rueda]').forEach(function (g) {
      g.onclick = function () {
        var t = tallerEstado.tareas[Number(g.getAttribute('data-tarea-idx'))]; if (!t) return;
        var k = g.getAttribute('data-rueda'); t.ruedas = t.ruedas || [];
        var i = t.ruedas.indexOf(k); if (i >= 0) t.ruedas.splice(i, 1); else t.ruedas.push(k);
        guardarEstadoTaller(true);
      };
    });
    document.querySelectorAll('#taller-tareas-lista [data-ruedas-todas]').forEach(function (b) {
      b.onclick = function () {
        var t = tallerEstado.tareas[Number(b.getAttribute('data-tarea-idx'))]; if (!t) return;
        t.ruedas = (t.ruedas || []).length === 4 ? [] : ['di', 'dd', 'ti', 'td'];
        guardarEstadoTaller(true);
      };
    });
    document.querySelectorAll('#taller-tareas-lista [data-eliminar-foto]').forEach(function (b) {
      b.onclick = function () {
        var t = tallerEstado.tareas[Number(b.getAttribute('data-tarea-idx'))];
        if (!t || !t.fotos) return;
        t.fotos.splice(Number(b.getAttribute('data-foto-idx')), 1);
        guardarEstadoTaller(true);
      };
    });
  }

  function guardarEstadoTaller(reRender) {
    if (!tallerEstado || !tallerEstado.citaId) return;
    tallerEstado.kilometraje = document.getElementById('taller-km').value.trim();
    tallerEstado.estadoGeneral = document.getElementById('taller-estado-general').value;
    tallerEstado.notaEstado = document.getElementById('taller-nota-estado').value.trim();
    var body = {
      kilometraje: tallerEstado.kilometraje,
      pastillasDel: tallerEstado.pastillasDel,
      pastillasTra: tallerEstado.pastillasTra,
      discosDel: tallerEstado.discosDel,
      discosTra: tallerEstado.discosTra,
      discosDelMm: tallerEstado.discosDelMm,
      discosTraMm: tallerEstado.discosTraMm,
      discosDelMin: tallerEstado.discosDelMin,
      discosTraMin: tallerEstado.discosTraMin,
      pastillasTraTipo: tallerEstado.pastillasTraTipo,
      pastillasTraBloqueada: tallerEstado.pastillasTraBloqueada,
      discosDelRectificar: tallerEstado.discosDelRectificar,
      discosTraRectificar: tallerEstado.discosTraRectificar,
      pastillasDelSensor: tallerEstado.pastillasDelSensor,
      pastillasDelReemplazar: tallerEstado.pastillasDelReemplazar,
      pastillasTraSensor: tallerEstado.pastillasTraSensor,
      pastillasTraReemplazar: tallerEstado.pastillasTraReemplazar,
      estadoGeneral: tallerEstado.estadoGeneral,
      notaEstado: tallerEstado.notaEstado,
      tareas: tallerEstado.tareas || [],
    };
    api('/citas/' + tallerEstado.citaId + '/estado-taller', { method: 'PATCH', body: body })
      .then(function () { if (reRender) renderTallerEstado(); })
      .catch(function (e) { avisar(e.message || 'No se pudo guardar el estado del auto.', true); });
  }

  function cargarEstadoTaller(citaId) {
    tallerEstado = null;
    tallerVehiculo = null;
    api('/citas/' + citaId).then(function (c) {
      tallerEstado = estadoDesdeCita(c);
      tallerVehiculo = vehiculoDesdeCita(c);
      renderTallerEstado();
    }).catch(function (e) {
      avisar(e.message || 'No se pudo cargar el estado del auto.', true);
    });
  }
  function vehiculoDesdeCita(c) {
    return {
      patente: c.patente, marca: c.marca, modelo: c.modelo, anio: c.anio,
      combustible: c.combustible, clienteNombre: c.cliente_nombre,
    };
  }
  function estadoDesdeCita(c) {
      return {
        citaId: c.id,
        kilometraje: c.kilometraje || '',
        pastillasDel: c.pastillas_del || '',
        pastillasTra: c.pastillas_tra || '',
        discosDel: c.discos_del || '',
        discosTra: c.discos_tra || '',
        discosDelMm: c.discos_del_mm || '',
        discosTraMm: c.discos_tra_mm || '',
        discosDelMin: c.discos_del_min || '',
        discosTraMin: c.discos_tra_min || '',
        discosDelFoto: c.discos_del_foto || '',
        discosTraFoto: c.discos_tra_foto || '',
        fotoTablero: c.foto_tablero || '',
        pastillasTraTipo: c.pastillas_tra_tipo || 'pastillas',
        pastillasTraBloqueada: !!c.pastillas_tra_bloqueada,
        discosDelRectificar: !!c.discos_del_rectificar,
        discosTraRectificar: !!c.discos_tra_rectificar,
        pastillasDelSensor: !!c.pastillas_del_sensor,
        pastillasDelReemplazar: !!c.pastillas_del_reemplazar,
        pastillasTraSensor: !!c.pastillas_tra_sensor,
        pastillasTraReemplazar: !!c.pastillas_tra_reemplazar,
        estadoGeneral: c.estado_general || '',
        notaEstado: c.nota_estado || '',
        tareas: Array.isArray(c.tareas) ? c.tareas : [],
      };
  }

  // Reabre el informe de una visita antigua (desde Vehículos).
  // Informe de una mantención registrada a mano (las antiguas, que no pasaron por una orden del Taller).
  function construirInformeMantencion(m, v) {
    var logoEl = document.getElementById('logo-header');
    var logoSrc = logoEl ? logoEl.src : '';
    var comb = v.combustible === 'diesel' ? 'Petróleo (diésel)' : 'Bencina';
    var f = String(m.fecha).slice(0, 10).split('-');
    var fechaTxt = f.length === 3 ? f[2] + '/' + f[1] + '/' + f[0] : '—';
    function cod(nombre, usado, codigo) { return usado ? '<tr><td>' + nombre + '</td><td>Cambiado' + (codigo ? ' · código ' + escapeHtml(codigo) : '') + '</td></tr>' : ''; }
    var filas =
      (m.aceite ? '<tr><td>Aceite de motor</td><td>' + escapeHtml(m.aceite) + (m.litros ? ' · ' + escapeHtml(m.litros) : '') + '</td></tr>' : '') +
      cod('Filtro de aceite', m.filtro_aceite, m.filtro_aceite_codigo) +
      cod('Filtro de aire', m.filtro_aire, m.filtro_aire_codigo) +
      cod('Filtro de polen', m.filtro_polen, m.filtro_polen_codigo) +
      cod(labelCombustible(v.combustible), m.filtro_combustible, m.filtro_combustible_codigo);
    return '<!doctype html><html><head><meta charset="utf-8"><title>Mantención ' + escapeHtml(v.patente || '') + '</title><style>' +
      'body{font-family:Arial,Helvetica,sans-serif;color:#141413;margin:40px;font-size:13px;}h1{font-size:22px;margin:0 0 4px;}' +
      '.top{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:18px;gap:20px;}' +
      '.marca-taller{text-align:right;font-size:12px;line-height:1.5;}.marca-taller img{height:46px;margin-bottom:6px;}.marca-taller strong{font-size:14px;display:block;}' +
      '.datos{margin-bottom:14px;line-height:1.7;}table{border-collapse:collapse;width:100%;margin-bottom:16px;font-size:12px;}td,th{border:1px solid #333;padding:5px 8px;text-align:left;}' +
      '.obs-box{border:1px solid #333;padding:12px 16px;}.obs-box h3{margin:0 0 8px;font-size:13px;}' +
      '@media print{.no-print{display:none;}}</style></head><body>' +
      '<div class="top"><div><h1>INFORME DE MANTENCIÓN</h1></div><div class="marca-taller">' +
        (logoSrc ? '<img src="' + logoSrc + '" alt="Nacar">' : '') +
        '<strong>NACAR AUTOMOTRIZ</strong>Camino San Alberto Hurtado 1630, Padre Hurtado<br>+56 9 8183 6269<br>tallernacarautomotriz.cl</div></div>' +
      '<div class="datos"><b>Patente:</b> ' + escapeHtml(v.patente || '—') + ' &nbsp; <b>Vehículo:</b> ' + escapeHtml([v.marca, v.modelo, v.anio].filter(Boolean).join(' ') || '—') +
        '<br><b>Cliente:</b> ' + escapeHtml(m.dueno_nombre || v.cliente_nombre || '—') + ' &nbsp; <b>Combustible:</b> ' + comb + (m.motor ? ' &nbsp; <b>Motor:</b> ' + escapeHtml(m.motor) : '') +
        '<br><b>Fecha:</b> ' + fechaTxt + ' &nbsp; <b>Kilometraje:</b> ' + (m.km ? Number(m.km).toLocaleString('es-CL') + ' km' : '—') + (m.tecnico ? ' &nbsp; <b>Técnico:</b> ' + escapeHtml(m.tecnico) : '') + '</div>' +
      (filas ? '<table><tr><th style="width:35%">Repuesto / insumo</th><th>Detalle</th></tr>' + filas + '</table>' : '') +
      (m.notas ? '<div class="obs-box"><h3>Observaciones</h3>' + escapeHtml(m.notas) + '</div>' : '') +
      '</body></html>';
  }

  function abrirInformeDeCita(citaId) {
    abrirVisorDoc('<p style="font-family:Arial;margin:40px;">Cargando informe…</p>');
    api('/citas/' + citaId).then(function (c) {
      abrirVisorDoc(construirInformeHtmlTaller(estadoDesdeCita(c), vehiculoDesdeCita(c)));
    }).catch(function (e) { cerrarVisorDoc(false); avisar(e.message || 'No se pudo cargar el informe.', true); });
  }

  function fechaInformeHoy() {
    var d = new Date();
    function pad(n) { return String(n).padStart(2, '0'); }
    return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear();
  }

  // Bloque de fotos para informe / orden (solo si hay al menos una).
  function bloqueFotosHtml(items, titulo) {
    var con = items.filter(function (i) { return i.f; });
    if (!con.length) return '';
    return '<div class="fotos-informe"><h3>' + escapeHtml(titulo) + '</h3><div class="fotos-fila">' +
      con.map(function (i) { return '<figure><img src="' + i.f + '" alt="' + escapeHtml(i.t) + '"><figcaption>' + escapeHtml(i.t) + '</figcaption></figure>'; }).join('') +
      '</div></div>';
  }
  var CSS_FOTOS_INFORME = '.fotos-informe{margin:0 0 16px;page-break-inside:avoid;}.fotos-informe h3{margin:0 0 8px;font-size:13px;}.fotos-fila{display:flex;flex-wrap:wrap;gap:10px;}.fotos-fila figure{margin:0;width:200px;}.fotos-fila img{width:200px;height:150px;object-fit:contain;background:#f2f2f2;border:1px solid #333;border-radius:4px;display:block;}.fotos-fila figcaption{font-size:11px;color:#555;margin-top:3px;}';

  function construirInformeHtmlTaller(b, v, esBorrador) {
    var logoEl = document.getElementById('logo-header');
    var logoSrc = logoEl ? logoEl.src : '';
    var nombreCliente = v ? (v.clienteNombre || '—') : '—';
    var marca = v ? v.marca : '';
    var modelo = v ? v.modelo : '';
    var anio = v ? v.anio : '';
    var combustible = v ? (v.combustible === 'diesel' ? 'Petróleo (diésel)' : 'Bencina') : '';
    var km = b.kilometraje || '—';
    var nombreTrasero = b.pastillasTraTipo === 'tambor' ? 'Balatas de freno traseras' : 'Pastillas de freno traseras';
    var nombreDiscosTrasero = b.pastillasTraTipo === 'tambor' ? 'Discos/tambores traseros' : 'Discos de freno traseros';

    function filaFreno(nombre, pct, bloqueada, rectificar, sensor, reemplazar) {
      var estadoTxt;
      if (bloqueada) estadoTxt = '—';
      else if (rectificar) estadoTxt = 'Rectificar';
      else if (reemplazar) estadoTxt = 'Cambiar';
      else if (pct === '' || pct === null || pct === undefined) estadoTxt = '—';
      else estadoTxt = labelPastillaPct(pct);
      var pctTxt = bloqueada ? '—' : ((pct === '' || pct === null || pct === undefined) ? '—' : (pct + '%'));
      var nombreTxt = nombre + (sensor ? ' (con sensor)' : '');
      return '<tr><td>' + escapeHtml(nombreTxt) + '</td><td class="celda-pct">' + pctTxt + '</td><td class="celda-estado-freno">' + escapeHtml(estadoTxt) + '</td></tr>';
    }
    var fp = frenosPedidos(b.tareas);
    var hayFrenos = fp.del || fp.tra;
    var filasFrenos = !hayFrenos ? '' :
      (fp.del ? filaFreno('Pastillas de freno delanteras', b.pastillasDel, false, false, b.pastillasDelSensor, b.pastillasDelReemplazar) +
      filaFreno('Discos de freno delanteros', b.discosDel, false, b.discosDelRectificar) : '') +
      (fp.tra ? filaFreno(nombreTrasero, b.pastillasTra, false, false, b.pastillasTraSensor, b.pastillasTraReemplazar) +
      filaFreno(nombreDiscosTrasero, b.discosTra, false, b.discosTraRectificar) : '');
    var tn = tareaNeumaticos(b.tareas), nn = (tn && tn.neumaticos) || {};
    var filasNeu = !tn ? '' : NEUMATICOS_POS.map(function (p) {
      var v = nn[p[0]], hay = !(v === '' || v === null || v === undefined);
      return '<tr><td>Neumático ' + p[1].toLowerCase() + '</td><td class="celda-pct">' + (hay ? v + '%' : '—') + '</td><td class="celda-estado-freno">' + escapeHtml(hay ? labelPastillaPct(v) : '—') + '</td></tr>';
    }).join('');

    var filasTareas = (b.tareas || []).map(function (t) {
      var estadoTxt = (t.estado === 'realizado' ? 'Realizado' : (t.estado === 'no_realizado' ? 'No se pudo realizar — ' + (t.motivo || 'sin motivo') : 'Pendiente')) + (detalleTarea(t) && t.nombre !== 'Revisión tren delantero' ? ' · ' + detalleTarea(t) : '') + (t.visibilidad === 'cliente' ? ' · Visible al cliente' : '');
      var diagTxt = t.diagnostico ? '<div style="margin-top:3px;font-weight:400;">' + escapeHtml(t.diagnostico) + '</div>' : '';
      return '<tr><td>' + escapeHtml(t.nombre) + '</td><td colspan="3" style="text-align:left;padding-left:10px;">' + escapeHtml(estadoTxt) + diagTxt + '</td></tr>';
    }).join('');

    // Observaciones = solo las recomendaciones futuras que escribe el mecánico (lo medido ya está en las tablas).
    var observaciones = b.notaEstado ? String(b.notaEstado).split(/\n+/).filter(function (x) { return x.trim(); }) : [];
    var liObs = observaciones.map(function (o) { return '<li>' + escapeHtml(o) + '</li>'; }).join('');

    return '<!doctype html><html><head><meta charset="utf-8"><title>Informe ' + escapeHtml(v ? v.patente : '') + '</title><style>' +
      'body{font-family:Arial,Helvetica,sans-serif;color:#141413;margin:40px;font-size:13px;}' +
      'h1{font-size:22px;margin:0 0 4px;}' +
      '.top{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:18px;gap:20px;}' +
      '.marca-taller{text-align:right;font-size:12px;line-height:1.5;white-space:nowrap;}' +
      '.marca-taller img{height:46px;margin-bottom:6px;}' +
      '.marca-taller strong{font-size:14px;display:block;}' +
      '.datos-cliente{margin-bottom:14px;font-size:13px;}' +
      'table{border-collapse:collapse;width:100%;margin-bottom:16px;font-size:12px;}' +
      'td,th{border:1px solid #333;padding:5px 8px;}' +
      '.celda-pct{text-align:center;width:70px;font-weight:700;}' +
      '.celda-estado-freno{text-align:center;width:110px;font-weight:700;}' +
      '.obs-box{border:1px solid #333;padding:12px 16px;}' + CSS_FOTOS_INFORME +
      '.obs-box h3{margin:0 0 8px;font-size:13px;}' +
      '.obs-box ol{margin:0;padding-left:20px;}' +
      '.acciones-no-print{margin-top:24px;}' +
      '.acciones-no-print button{font-family:inherit;font-size:14px;padding:10px 18px;border-radius:8px;border:none;cursor:pointer;background:#D9642E;color:#fff;}' +
      '.borrador-banner{background:#FFF3CD;border:2px dashed #C99700;color:#6B4E00;font-weight:700;text-align:center;padding:10px;margin:-10px 0 18px;border-radius:6px;}' +
      '@media print{ .acciones-no-print{display:none;} }' +
    '</style></head><body>' +
      (esBorrador ? '<div class="borrador-banner">BORRADOR — el trabajo todavía no termina; este informe puede cambiar.</div>' : '') +
      '<div class="top">' +
        '<div><h1>INFORME DEL ESTADO DEL VEHÍCULO</h1></div>' +
        '<div class="marca-taller">' +
          (logoSrc ? '<img src="' + logoSrc + '" alt="Nacar">' : '') +
          '<strong>NACAR AUTOMOTRIZ</strong>' +
          'Camino San Alberto Hurtado 1630, Padre Hurtado<br>+56 9 8183 6269<br>tallernacarautomotriz.cl' +
        '</div>' +
      '</div>' +
      '<div class="datos-cliente"><strong>NOMBRE:</strong> ' + escapeHtml(nombreCliente) + ' &nbsp;&nbsp; <strong>FECHA:</strong> ' + fechaInformeHoy() + '</div>' +
      '<table>' +
        '<tr><td><strong>MARCA:</strong> ' + escapeHtml(marca) + '</td><td><strong>MODELO:</strong> ' + escapeHtml(modelo) + '</td><td><strong>AÑO:</strong> ' + escapeHtml(anio) + '</td></tr>' +
        '<tr><td><strong>COMBUSTIBLE:</strong> ' + escapeHtml(combustible) + '</td><td><strong>PATENTE:</strong> ' + escapeHtml(v ? v.patente : '') + '</td><td><strong>KILOMETRAJE:</strong> ' + escapeHtml(km) + '</td></tr>' +
      '</table>' +
      (hayFrenos ? '<table><tr><th>FRENOS</th><th>% VIDA ÚTIL</th><th>ESTADO</th></tr>' + filasFrenos + '</table>' : '') +
      (function () {
        var rev = (b.tareas || []).filter(function (t) { return t.nombre === 'Revisión tren delantero' && t.piezasEstado && Object.keys(t.piezasEstado).length; })[0];
        if (!rev) return '';
        var COL = { bien: '#2F7D32', desgaste: '#B7791F', cambiar: '#B3392A' };
        return '<table><tr><th>TREN DELANTERO</th><th colspan="3">ESTADO</th></tr>' + PIEZAS_TREN.map(function (p) {
          var e = rev.piezasEstado[p[0]]; var lab = ESTADOS_PIEZA.filter(function (x) { return x[0] === e; })[0];
          return '<tr><td>' + escapeHtml(p[1]) + '</td><td colspan="3" style="text-align:left;padding-left:10px;font-weight:700;color:' + (COL[e] || '#555') + '">' + (lab ? lab[1] : 'No revisado') + '</td></tr>';
        }).join('') + '</table>';
      })() +
      (filasNeu ? '<table><tr><th>NEUMÁTICOS</th><th>% VIDA ÚTIL</th><th>ESTADO</th></tr>' + filasNeu + '</table>' : '') +
      (function () {
        var tn = (b.tareas || []).filter(function (t) { return t.nombre === 'Revisión de niveles' && t.niveles; })[0];
        if (!tn) return '';
        var filas = NIVELES.filter(function (p) { var d = tn.niveles[p[0]]; return d && d.pct !== '' && d.pct !== undefined && d.pct !== null; }).map(function (p) {
          var d = tn.niveles[p[0]];
          return '<tr><td>' + escapeHtml(p[1]) + '</td><td><div style="position:relative;height:10px;background:#E4DED7;border-radius:5px;margin:3px 0"><div style="position:absolute;left:0;top:0;bottom:0;width:' + Number(d.pct) + '%;background:#D9642E;border-radius:5px"></div></div><div style="display:flex;justify-content:space-between;font-size:9px;color:#777"><span>MIN</span><span>MAX</span></div></td><td>' + escapeHtml(labelNivelPct(d.pct)) + '</td></tr>';
        }).join('');
        var fotos = NIVELES.filter(function (p) { return tn.niveles[p[0]] && tn.niveles[p[0]].foto; }).map(function (p) { return { t: p[1], f: tn.niveles[p[0]].foto }; });
        return (filas ? '<table><tr><th>NIVELES</th><th>CANTIDAD</th><th>ESTADO</th></tr>' + filas + '</table>' : '') + (fotos.length ? bloqueFotosHtml(fotos, 'FOTOS DE LOS NIVELES') : '');
      })() +
      (hayFrenos ? bloqueFotosHtml([
        { t: 'Disco delantero' + (b.discosDelMm ? ' — ' + b.discosDelMm + ' mm' + (b.discosDelMin ? ' (mín. ' + b.discosDelMin + ')' : '') : ''), f: b.discosDelFoto },
        { t: (b.pastillasTraTipo === 'tambor' ? 'Tambor trasero' : 'Disco trasero') + (b.discosTraMm ? ' — ' + b.discosTraMm + ' mm' + (b.discosTraMin ? (b.pastillasTraTipo === 'tambor' ? ' (máx. ' : ' (mín. ') + b.discosTraMin + ')' : '') : ''), f: b.discosTraFoto },
      ], 'FOTOS DE LOS DISCOS') : '') +
      bloqueFotosHtml([{ t: 'Tablero al ingresar', f: b.fotoTablero }], 'TABLERO') +
      (b.tareas || []).map(function (t) {
        var fs = Array.isArray(t.fotos) ? t.fotos : [];
        return bloqueFotosHtml(fs.map(function (src, i) { return { t: 'Foto ' + (i + 1), f: src }; }), 'FOTOS — ' + String(t.nombre || '').toUpperCase());
      }).join('') +
      (filasTareas ? '<table><tr><th>TRABAJOS SOLICITADOS</th><th colspan="3">ESTADO</th></tr>' + filasTareas + '</table>' : '') +
      (observaciones.length ? '<div class="obs-box"><h3>OBSERVACIONES Y RECOMENDACIONES</h3><ol>' + liObs + '</ol></div>' : '') +
      '<div class="acciones-no-print"><button onclick="window.print()">Imprimir / Guardar como PDF</button></div>' +
    '</body></html>';
  }

  document.getElementById('taller-guardar').onclick = function () {
    guardarEstadoTaller(true);
    avisar('Estado del auto guardado.');
  };
  document.getElementById('taller-km').addEventListener('blur', function () { guardarEstadoTaller(false); });
  document.getElementById('taller-estado-general').addEventListener('change', function () { guardarEstadoTaller(false); });
  document.getElementById('taller-nota-estado').addEventListener('blur', function () { guardarEstadoTaller(false); });
  document.getElementById('taller-borrador-informe').onclick = function () {
    if (!tallerEstado || !tallerVehiculo) return;
    guardarEstadoTaller(false);
    abrirVisorDoc(construirInformeHtmlTaller(tallerEstado, tallerVehiculo, true)); // no libera el elevador ni cierra nada
  };
  document.getElementById('taller-generar-informe').onclick = function () {
    if (!tallerEstado || !tallerVehiculo) return;
    guardarEstadoTaller(false);
    var bahiaId = document.getElementById('cita-bahia-id').value;
    var html = construirInformeHtmlTaller(tallerEstado, tallerVehiculo);
    abrirVisorDoc(html);
    // Solo hay bahía que liberar si el auto llegó a entrar físicamente de verdad — un bahia_id
    // "sugerido" en una cita que nunca se ingresó no ocupa nada.
    if (!bahiaId || !citaActualIngresada) {
      cerrarModalCita();
      cargarCitasPendientes();
      cargarCalendarioSemana();
      avisar('Informe generado.');
      return;
    }
    api('/bahias/' + bahiaId + '/liberar', { method: 'POST', body: { cita_id: Number(document.getElementById('cita-id').value) || undefined } }).then(function () {
      cerrarModalCita();
      cargarBahias();
      cargarCalendarioSemana();
      avisar('Informe generado — la bahía queda disponible.');
    }).catch(function (e) { avisar(e.message || 'No se pudo liberar la bahía.', true); });
  };

  // ---------- Orden de trabajo (3-nov-2026) ----------
  // Los mecánicos tocan la patente de un elevador ocupado y ven la orden de trabajo del auto
  // (qué se le va a hacer, trabajos pedidos, avisos del chat) lista para imprimir o guardar como
  // PDF — misma mecánica que el informe de "Estado del auto": una ventana con el HTML y un botón
  // "Imprimir / Guardar como PDF". La ventana se abre ANTES de pedir los datos (dentro del clic)
  // porque los navegadores bloquean ventanas que se abren después de una espera.
  function construirOrdenTrabajoHtml(c, comentarios) {
    var logoEl = document.getElementById('logo-header');
    var logoSrc = logoEl ? logoEl.src : '';
    var combustible = c.combustible === 'diesel' ? 'Petróleo (diésel)' : 'Bencina';
    var d = c.ingresado_en ? new Date(c.ingresado_en) : new Date();
    function pad(n) { return String(n).padStart(2, '0'); }
    var fechaTxt = pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear();
    var horaTxt = horaDeTimestamp(c.ingresado_en || d.toISOString());
    var tareas = Array.isArray(c.tareas) ? c.tareas : [];

    var filasTareas = tareas.map(function (t) {
      var hecho = t.estado === 'realizado';
      var noPudo = t.estado === 'no_realizado';
      var det = detalleTarea(t) ? '<div class="sub"><b>' + escapeHtml(detalleTarea(t)) + '</b></div>' : '';
      var diag = det + (noPudo ? '<div class="sub">No se pudo realizar: ' + escapeHtml(t.motivo || 'sin motivo') + '</div>' : (t.diagnostico ? '<div class="sub">' + escapeHtml(t.diagnostico) + '</div>' : ''));
      return '<tr><td class="chk">' + (hecho ? '☑' : (noPudo ? '☒' : '☐')) + '</td><td>' + escapeHtml(t.nombre) + diag + '</td></tr>';
    }).join('');

    var avisos = (comentarios || []).map(function (m) {
      return '<li>' + (m.atrasado ? '⚠️ ' : '') + escapeHtml(m.mensaje) +
        ' <span class="sub">— ' + escapeHtml(m.autor_nombre || '') + ' ' + horaDeTimestamp(m.creado_en) + '</span></li>';
    }).join('');

    var lineasEnBlanco = '<div class="linea"></div><div class="linea"></div><div class="linea"></div><div class="linea"></div>';

    return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Orden de trabajo ' + escapeHtml(c.patente) + '</title><style>img{max-width:100%;height:auto;}.top{flex-wrap:wrap;}' +
      'body{font-family:Arial,Helvetica,sans-serif;color:#141413;margin:40px;font-size:13px;}' +
      'h1{font-size:22px;margin:0 0 4px;}' +
      '.top{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:18px;gap:20px;}' +
      '.marca-taller{text-align:right;font-size:12px;line-height:1.5;white-space:nowrap;}' +
      '.marca-taller img{height:46px;margin-bottom:6px;}' +
      '.marca-taller strong{font-size:14px;display:block;}' +
      '.patente-grande{font-size:34px;font-weight:700;letter-spacing:0.06em;border:3px solid #141413;border-radius:8px;display:inline-block;padding:4px 18px;margin:6px 0 4px;}' +
      'table{border-collapse:collapse;width:100%;margin-bottom:16px;font-size:12px;}' +
      'td,th{border:1px solid #333;padding:6px 8px;text-align:left;}' +
      'td.chk{width:34px;text-align:center;font-size:18px;}' +
      '.sub{font-size:11px;color:#555;}' +
      '.caja{border:1px solid #333;padding:12px 16px;margin-bottom:16px;}' +
      '.caja h3{margin:0 0 8px;font-size:13px;}' +
      '.caja ul{margin:0;padding-left:20px;}' +
      '.linea{border-bottom:1px solid #999;height:26px;}' + CSS_FOTOS_INFORME +
      '.acciones-no-print{margin-top:24px;}' +
      '.acciones-no-print button{font-family:inherit;font-size:14px;padding:10px 18px;border-radius:8px;border:none;cursor:pointer;background:#D9642E;color:#fff;}' +
      '@media print{ .acciones-no-print{display:none;} body{margin:20px;} }' +
    '</style></head><body>' +
      '<div class="top">' +
        '<div><h1>ORDEN DE TRABAJO</h1><div class="patente-grande">' + escapeHtml(c.patente) + '</div>' +
          '<div>' + escapeHtml((c.marca || '') + ' ' + (c.modelo || '') + (c.anio ? ' · ' + c.anio : '')) + '</div></div>' +
        '<div class="marca-taller">' +
          (logoSrc ? '<img src="' + logoSrc + '" alt="Nacar">' : '') +
          '<strong>NACAR AUTOMOTRIZ</strong>' +
          'Camino San Alberto Hurtado 1630, Padre Hurtado<br>+56 9 8183 6269<br>tallernacarautomotriz.cl' +
        '</div>' +
      '</div>' +
      '<table>' +
        '<tr><td><strong>CLIENTE:</strong> ' + escapeHtml(c.cliente_nombre || '—') + '</td><td><strong>COMBUSTIBLE:</strong> ' + escapeHtml(combustible) + '</td></tr>' +
        '<tr><td><strong>UBICACIÓN:</strong> ' + escapeHtml(c.bahia_nombre || '—') + '</td><td><strong>INGRESO:</strong> ' + fechaTxt + ' ' + horaTxt + '</td></tr>' +
        '<tr><td colspan="2"><strong>KILOMETRAJE:</strong> ' + escapeHtml(c.kilometraje || '—') + '</td></tr>' +
      '</table>' +
      '<div class="caja"><h3>QUÉ SE LE VA A HACER</h3>' + (c.nota ? escapeHtml(c.nota) : '<span class="sub">Sin descripción — consultar con el asesor.</span>') + '</div>' +
      (filasTareas ? '<table><tr><th colspan="2">TRABAJOS A REALIZAR</th></tr>' + filasTareas + '</table>' : '') +
      (avisos ? '<div class="caja"><h3>AVISOS Y COMENTARIOS</h3><ul>' + avisos + '</ul></div>' : '') +
      bloqueFotosHtml([
        { t: 'Tablero al ingresar', f: c.foto_tablero },
        { t: 'Disco delantero' + (c.discos_del_mm ? ' — ' + c.discos_del_mm + ' mm' + (c.discos_del_min ? ' (mín. ' + c.discos_del_min + ')' : '') : ''), f: c.discos_del_foto },
        { t: 'Disco trasero' + (c.discos_tra_mm ? ' — ' + c.discos_tra_mm + ' mm' + (c.discos_tra_min ? ' (mín. ' + c.discos_tra_min + ')' : '') : ''), f: c.discos_tra_foto },
      ], 'FOTOS') +
      '<div class="caja"><h3>OBSERVACIONES DEL MECÁNICO</h3>' + lineasEnBlanco + '</div>' +
      '<div class="acciones-no-print"><button onclick="window.print()">Imprimir / Guardar como PDF</button></div>' +
    '</body></html>';
  }

  // Visor de documentos DENTRO de la app (orden de trabajo, informe): una pantalla completa con
  // "← Volver" e "Imprimir / PDF". Antes se abría otra ventana, que en el celular instalado
  // (Android no la abría; iPhone no dejaba volver) era inservible.
  function cerrarVisorDoc(desdeHistorial) {
    var v = document.getElementById('visor-doc');
    if (v.hidden) return;
    v.hidden = true;
    document.getElementById('visor-frame').srcdoc = '';
    if (!desdeHistorial && history.state && history.state.visorDoc) history.back();
  }
  function abrirVisorDoc(html) {
    var v = document.getElementById('visor-doc');
    document.getElementById('visor-frame').srcdoc = html;
    if (v.hidden) {
      v.hidden = false;
      try { history.pushState({ visorDoc: 1 }, ''); } catch (e) {}
    }
  }
  document.getElementById('visor-volver').onclick = function () { cerrarVisorDoc(false); };
  document.getElementById('visor-imprimir').onclick = function () {
    var f = document.getElementById('visor-frame');
    try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { avisar('No se pudo abrir la impresión.', true); }
  };
  // El botón "atrás" del celular también cierra el visor en vez de salirse de la app.
  window.addEventListener('popstate', function () { cerrarVisorDoc(true); });

  function abrirOrdenTrabajo(citaId) {
    if (!citaId) { avisar('No se encontró la cita de este auto.', true); return; }
    abrirVisorDoc('<p style="font-family:Arial;margin:40px;">Cargando orden de trabajo…</p>');
    Promise.all([
      api('/citas/' + citaId),
      api('/citas/' + citaId + '/comentarios').catch(function () { return []; }),
    ]).then(function (r) {
      abrirVisorDoc(construirOrdenTrabajoHtml(r[0], r[1]));
    }).catch(function (e) {
      cerrarVisorDoc(false);
      avisar(e.message || 'No se pudo cargar la orden de trabajo.', true);
    });
  }

  var ingresoDirecto = false;
  var citaLeadId = null; // si la cita se está agendando desde un lead, al guardar el lead pasa a "agendado"
  function abrirModalCita(modo, datos) {
    citaModoActual = modo;
    citaLeadId = modo === 'nueva' && datos.leadId ? datos.leadId : null;
    ingresoDirecto = modo === 'nueva' && !!datos.ingresarAhora;
    var modal = document.getElementById('modal-cita');
    var btnGuardarCita = document.getElementById('cita-guardar');
    btnGuardarCita.disabled = false;
    btnGuardarCita.textContent = 'Guardar';
    document.getElementById('cita-id').value = modo === 'editar' ? datos.id : '';
    document.getElementById('cita-bahia-id').value = datos.bahia_id || '';
    citaActualIngresada = modo === 'editar' && !!datos.ingresado_en;
    document.getElementById('cita-bahia-nombre').value = datos.ingresado_en
      ? (datos.bahia_nombre || '') + ' — ya ingresado'
      : (datos.bahia_id ? 'Sugerido: ' + (datos.bahia_nombre || '') : 'Pendiente (sin elevador asignado)');
    document.getElementById('modal-cita-titulo').textContent = modo === 'editar' ? 'Editar cita' : (ingresoDirecto ? 'Ingresar auto sin cita' : 'Nueva cita');
    document.getElementById('cita-fila-fecha').hidden = ingresoDirecto;
    document.getElementById('cita-fila-hora-fin').hidden = ingresoDirecto;
    document.getElementById('cita-fila-tablero').hidden = !ingresoDirecto;
    document.getElementById('cita-tablero').value = '';
    if (ingresoDirecto) document.getElementById('cita-bahia-nombre').value = 'Entra a: ' + (datos.bahia_nombre || '');

    var campoPatente = document.getElementById('cita-campo-patente');
    var vehiculoTxt = document.getElementById('cita-vehiculo-txt');
    var btnEliminar = document.getElementById('cita-eliminar');
    var btnNoLlego = document.getElementById('cita-no-llego');
    var chatWrap = document.getElementById('cita-chat-wrap');
    var chatHint = document.getElementById('cita-chat-hint');
    var toggleNuevo = document.getElementById('cita-toggle-nuevo');
    var bloqueNuevo = document.getElementById('cita-vehiculo-nuevo');
    var tallerWrap = document.getElementById('taller-estado-wrap');
    document.getElementById('cita-wa-wrap').hidden = true;
    var tallerHint = document.getElementById('taller-estado-hint');

    if (modo === 'nueva') {
      campoPatente.hidden = false;
      document.getElementById('cita-patente').value = datos.patente || '';
      document.getElementById('cita-dl-patente').innerHTML = '';
      ultimaPatenteBuscadaCita = '';
      document.getElementById('cita-patente-hint').hidden = true;
      vehiculoTxt.hidden = true;
      btnEliminar.hidden = true;
      btnNoLlego.hidden = true;
      chatWrap.hidden = true;
      chatHint.hidden = false;
      tallerWrap.hidden = true;
      tallerHint.hidden = false;
      tallerEstado = null;
      tallerVehiculo = null;
      document.getElementById('cita-fecha').value = datos.fecha || '';
      document.getElementById('cita-hora-inicio').value = datos.hora || '';
      document.getElementById('cita-hora-fin').value = '';
      document.getElementById('cita-nota').value = datos.nota || '';
      toggleNuevo.hidden = false;
      bloqueNuevo.hidden = true;
      document.getElementById('cita-nv-marca').innerHTML = opcionesSelect(marcasCache, '', '+ Agregar marca nueva...');
      ligarSelectNuevo('cita-nv-marca');
      document.getElementById('cita-nv-modelo').value = '';
      document.getElementById('cita-nv-anio').value = '';
      document.getElementById('cita-nv-combustible').value = 'bencina';
      document.getElementById('cita-nv-motor').value = '';
      if (buscadoresCliente.cita) buscadoresCliente.cita.reset();
      document.getElementById('cita-nv-cliente').value = '';
      document.getElementById('cita-nv-correo').value = '';
      document.getElementById('cita-nv-telefono').value = '';
    } else {
      toggleNuevo.hidden = true;
      bloqueNuevo.hidden = true;
      campoPatente.hidden = true;
      vehiculoTxt.hidden = false;
      var autoLinea = escapeHtml(datos.patente) + ' — ' + escapeHtml(datos.marca || '') + ' ' +
        escapeHtml(datos.modelo || '') + (datos.cliente_nombre ? ' · ' + escapeHtml(datos.cliente_nombre) : '');
      vehiculoTxt.innerHTML = autoLinea;
      btnEliminar.hidden = false;
      btnEliminar.removeAttribute('data-confirmar');
      btnEliminar.textContent = 'Cancelar cita';
      // "Cliente no llegó" solo tiene sentido mientras el auto todavía no entró físicamente.
      btnNoLlego.hidden = !!datos.ingresado_en;
      btnNoLlego.removeAttribute('data-confirmar');
      btnNoLlego.textContent = 'Cliente no llegó';
      document.getElementById('cita-fecha').value = String(datos.fecha).slice(0, 10);
      document.getElementById('cita-hora-inicio').value = horaCorta(datos.hora_inicio);
      document.getElementById('cita-hora-fin').value = horaCorta(datos.hora_fin);
      document.getElementById('cita-nota').value = datos.nota || '';
      chatHint.hidden = true;
      chatWrap.hidden = false;
      document.getElementById('cita-chat-mensaje').value = '';
      document.getElementById('cita-chat-atrasado').checked = false;
      cargarComentariosCita(datos.id);
      cargarWhatsappCita(datos.id, !!datos.ingresado_en);
      // "Estado del auto" (frenos, checklist, fotos) solo tiene sentido cuando el auto ya
      // entró físicamente al elevador/patio — en la agenda (lo que arma Andy) solo se dice a
      // qué viene, el mecánico recién completa el estado una vez que el auto está ahí.
      // Antes de ingresar, Andy solo elige los trabajos a realizar (aparecen en la orden de
      // trabajo); el resto (km, frenos %, estado, fotos) queda oculto hasta que el auto entra.
      tallerHint.hidden = true;
      tallerWrap.hidden = false;
      tallerWrap.classList.toggle('taller-agenda', !datos.ingresado_en);
      document.getElementById('taller-guardar').textContent = datos.ingresado_en ? 'Guardar estado del auto' : 'Guardar trabajos';
      cargarEstadoTaller(datos.id);
    }
    // Cuenta con la agenda en "solo ver": se muestra la cita pero no se puede cambiar nada.
    var editable = puedeEditarAgenda();
    ['cita-fecha', 'cita-hora-inicio', 'cita-hora-fin', 'cita-nota', 'cita-patente'].forEach(function (i) {
      document.getElementById(i).disabled = !editable;
    });
    document.getElementById('cita-guardar').hidden = !editable;
    if (!editable) {
      btnEliminar.hidden = true;
      btnNoLlego.hidden = true;
      toggleNuevo.hidden = true;
      bloqueNuevo.hidden = true;
      document.getElementById('cita-wa-wrap').hidden = true;
      document.getElementById('modal-cita-titulo').textContent = 'Cita (solo lectura)';
    }
    modal.hidden = false;
  }

  // ---------- Aviso al cliente por WhatsApp (botón que abre wa.me con el mensaje ya escrito) ----------
  var waCita = null; // { id, telefono, confirmada, mensaje }

  function numeroWhatsapp(tel) {
    var d = String(tel || '').replace(/\D/g, '');
    if (!d) return '';
    if (d.indexOf('56') === 0 && d.length >= 11) return d;
    if (d.charAt(0) === '0') d = d.slice(1);
    if (d.length === 9) return '56' + d;
    return d;
  }

  function mensajeWhatsappCita(c) {
    var nombre = c.cliente_nombre ? ' ' + String(c.cliente_nombre).split(' ')[0] : '';
    var auto = [c.marca, c.modelo].filter(Boolean).join(' ') || 'tu vehículo';
    var f = new Date(String(c.fecha).slice(0, 10) + 'T12:00:00');
    var dias = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
    var fechaTxt = dias[f.getDay()] + ' ' + f.getDate() + '/' + (f.getMonth() + 1);
    // Sin emojis: el enlace wa.me de WhatsApp los daña (salen como "�") al redirigir.
    return 'Hola' + nombre + ', te escribimos del *Taller Nacar Automotriz*.\n\n' +
      'Te agendamos tu hora:\n' +
      '*Vehículo:* ' + auto + ' (' + c.patente + ')\n' +
      '*Día y hora:* ' + fechaTxt + ', ' + horaCorta(c.hora_inicio) + ' hrs\n' +
      (c.nota ? '*Trabajo:* ' + c.nota + '\n' : '') +
      '\n¿Puedes venir? Confírmanos aquí:\n' + 'https://agenda.tallernacarautomotriz.cl/c/' + c.token_confirmacion;
  }

  function pintarWhatsappCita() {
    var sin = document.getElementById('cita-wa-sin-tel');
    var con = document.getElementById('cita-wa-con-tel');
    var tiene = !!numeroWhatsapp(waCita.telefono);
    sin.hidden = tiene;
    con.hidden = !tiene;
    var b = document.getElementById('cita-wa-confirmada');
    b.classList.toggle('activo', !!waCita.confirmada);
    b.textContent = waCita.confirmada ? '✓ Confirmada por el cliente' : 'Marcar confirmada';
    var estado = document.getElementById('cita-wa-estado');
    estado.textContent = waCita.respuesta === 'no' ? '✗ El cliente respondió que NO puede en ese horario.' :
      (waCita.confirmada ? '✓ El cliente confirmó su hora.' : 'Sin respuesta del cliente todavía.');
    estado.style.color = waCita.respuesta === 'no' ? 'var(--danger-text)' : '';
  }

  function cargarWhatsappCita(citaId, ingresada) {
    var wrap = document.getElementById('cita-wa-wrap');
    waCita = null;
    if (ingresada || !tieneAcceso('agenda') || !puedeEditarAgenda()) { wrap.hidden = true; return; }
    api('/citas/' + citaId).then(function (c) {
      if (String(document.getElementById('cita-id').value) !== String(citaId)) return;
      document.getElementById('cita-wa-dueno').textContent = c.cliente_nombre ? 'Dueño: ' + c.cliente_nombre : 'Este auto todavía no tiene dueño asociado.';
      document.getElementById('cita-wa-buscar').value = '';
      document.getElementById('cita-wa-resultados').innerHTML = '';
      waCita = { id: c.id, telefono: c.cliente_telefono || '', confirmada: !!c.confirmada_cliente, mensaje: mensajeWhatsappCita(c), respuesta: c.respuesta_cliente || '' };
      wrap.hidden = false;
      document.getElementById('cita-wa-tel').value = waCita.telefono;
      pintarWhatsappCita();
    }).catch(function () { wrap.hidden = true; });
  }

  document.getElementById('cita-wa-enviar').onclick = function () {
    if (!waCita) return;
    var url = 'https://wa.me/' + numeroWhatsapp(waCita.telefono) + '?text=' + encodeURIComponent(waCita.mensaje);
    window.open(url, '_blank');
  };
  document.getElementById('cita-wa-confirmada').onclick = function () {
    if (!waCita) return;
    var nuevo = !waCita.confirmada;
    api('/citas/' + waCita.id + '/confirmacion', { method: 'PATCH', body: { confirmada: nuevo } })
      .then(function () { waCita.confirmada = nuevo; waCita.respuesta = nuevo ? 'si' : ''; pintarWhatsappCita(); cargarCalendarioSemana(); })
      .catch(function (e) { avisar(e.message || 'No se pudo guardar.', true); });
  };
  document.getElementById('cita-wa-cambiar-tel').onclick = function () {
    document.getElementById('cita-wa-con-tel').hidden = true;
    document.getElementById('cita-wa-sin-tel').hidden = false;
  };
  // Buscar un dueño que ya existe (por nombre o teléfono) y asociarle el auto de esta cita.
  var timerBuscarDueno = null;
  document.getElementById('cita-wa-buscar').oninput = function () {
    var q = this.value.trim();
    var res = document.getElementById('cita-wa-resultados');
    clearTimeout(timerBuscarDueno);
    if (q.length < 2) { res.innerHTML = ''; return; }
    timerBuscarDueno = setTimeout(function () {
      api('/clientes?q=' + encodeURIComponent(q)).then(function (lista) {
        if (!lista.length) { res.innerHTML = '<small>No hay dueños con eso. Escribe el número abajo y se creará.</small>'; return; }
        res.innerHTML = lista.map(function (cl) {
          return '<button type="button" data-cliente-id="' + cl.id + '">' + escapeHtml(cl.nombre) +
            ' <small>' + (cl.telefono ? escapeHtml(cl.telefono) : 'sin teléfono') + ' · ' + cl.vehiculos_count + ' auto(s)</small></button>';
        }).join('');
        res.querySelectorAll('button').forEach(function (b) {
          b.onclick = function () {
            if (!waCita) return;
            var citaId = waCita.id;
            api('/citas/' + citaId + '/dueno', { method: 'PATCH', body: { clienteId: Number(b.getAttribute('data-cliente-id')) } })
              .then(function () { avisar('Dueño asociado a este auto.'); cargarWhatsappCita(citaId, false); cargarCalendarioSemana(); })
              .catch(function (e) { avisar(e.message || 'No se pudo asociar el dueño.', true); });
          };
        });
      }).catch(function () { res.innerHTML = ''; });
    }, 250);
  };
  document.getElementById('cita-wa-guardar-tel').onclick = function () {
    if (!waCita) return;
    var tel = document.getElementById('cita-wa-tel').value.trim();
    if (!numeroWhatsapp(tel)) { avisar('Escribe un número de WhatsApp válido.', true); return; }
    api('/citas/' + waCita.id + '/telefono-cliente', { method: 'PATCH', body: { telefono: tel } })
      .then(function () { waCita.telefono = tel; pintarWhatsappCita(); avisar('Número guardado.'); })
      .catch(function (e) { avisar(e.message || 'No se pudo guardar el número.', true); });
  };

  // ---------- Chat de comentarios de la cita (avisos, atrasos, problemas) ----------
  function cargarComentariosCita(citaId) {
    var cont = document.getElementById('cita-chat-lista');
    cont.innerHTML = '<p class="sin-mant">Cargando...</p>';
    api('/citas/' + citaId + '/comentarios').then(function (lista) {
      if (!lista.length) {
        cont.innerHTML = '<p class="cita-chat-vacio">Todavía no hay comentarios para este auto.</p>';
        return;
      }
      cont.innerHTML = lista.map(renderComentarioChat).join('');
      cont.scrollTop = cont.scrollHeight;
    }).catch(function () {
      cont.innerHTML = '<p class="cita-chat-vacio">No se pudieron cargar los comentarios.</p>';
    });
  }

  function renderComentarioChat(c) {
    return '<div class="cita-chat-msg' + (c.atrasado ? ' atrasado' : '') + '">' +
      '<span class="cita-chat-autor">' + (c.atrasado ? '⚠️ ' : '') + escapeHtml(c.autor_nombre) +
        '<span class="cita-chat-hora">' + fechaHoraBonita(c.creado_en) + '</span></span>' +
      '<p class="cita-chat-texto">' + escapeHtml(c.mensaje) + '</p>' +
    '</div>';
  }

  document.getElementById('cita-chat-enviar').onclick = function () {
    var citaId = document.getElementById('cita-id').value;
    var mensaje = document.getElementById('cita-chat-mensaje').value.trim();
    var atrasado = document.getElementById('cita-chat-atrasado').checked;
    if (!citaId) return;
    if (!mensaje) { avisar('Escribe un mensaje antes de enviar.', true); return; }
    api('/citas/' + citaId + '/comentarios', { method: 'POST', body: { mensaje: mensaje, atrasado: atrasado } })
      .then(function () {
        document.getElementById('cita-chat-mensaje').value = '';
        document.getElementById('cita-chat-atrasado').checked = false;
        cargarComentariosCita(citaId);
        // el estado de atraso de la cita pudo haber cambiado: refrescar tarjetas y calendario.
        cargarBahias();
        cargarCalendarioSemana();
      })
      .catch(function (e) { avisar(e.message || 'No se pudo enviar el comentario.', true); });
  };
  document.getElementById('cita-chat-mensaje').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); document.getElementById('cita-chat-enviar').click(); }
  });

  function cerrarModalCita() {
    document.getElementById('modal-cita').hidden = true;
  }

  document.getElementById('cita-cerrar').onclick = cerrarModalCita;
  document.getElementById('cita-x').onclick = cerrarModalCita;
  document.getElementById('modal-cita').addEventListener('click', function (e) {
    if (e.target === this) cerrarModalCita();
  });

  // Al revelar el bloque de "patente nueva" (a mano, o automático tras el primer intento
  // fallido), intentamos reconocer el auto igual que lo hace el Simulador: primero en la base
  // del taller (si ya existiera, esto ni se llegaría a mostrar) y si no, en el registro
  // nacional de vehículos (GetAPI, si está contratado) — así no hay que escribir a mano
  // marca/modelo/año/combustible cuando la patente SÍ se puede identificar sola. Si no se puede
  // (patente muy nueva, GetAPI no configurado, o falla la consulta), no pasa nada: se completa
  // a mano como ya funcionaba, sin bloquear ni avisar de un error (agregado 15-sep-2026, a
  // pedido del usuario: "cuando pongo una patente nueva no se carga qué auto es").
  function intentarAutocompletarVehiculoNuevo(patente) {
    if (!patente) return;
    api('/vehiculos/buscar/' + encodeURIComponent(patente)).then(function (v) {
      if (v._origen !== 'api_nacional') return; // ya estaba en la base -> no debería pasar por aquí
      if (v.marca) {
        document.getElementById('cita-nv-marca').innerHTML = opcionesSelect(marcasCache, v.marca, '+ Agregar marca nueva...');
        ligarSelectNuevo('cita-nv-marca');
        document.getElementById('cita-nv-marca-nueva').hidden = true;
      }
      var modeloEl = document.getElementById('cita-nv-modelo');
      if (v.modelo && !modeloEl.value) modeloEl.value = v.modelo;
      var anioEl = document.getElementById('cita-nv-anio');
      if (v.anio && !anioEl.value) anioEl.value = v.anio;
      if (v.combustible) document.getElementById('cita-nv-combustible').value = v.combustible;
      var motorEl = document.getElementById('cita-nv-motor');
      if (v.motor && !motorEl.value) motorEl.value = v.motor;
      avisar('Auto identificado en el registro nacional — se completó marca/modelo solo. Revisa y corrige si algo no calza, y completa el cliente.');
    }).catch(function () {
      // No se pudo identificar sola (ni en la base ni en el registro nacional, o GetAPI no
      // está configurado) — se sigue completando a mano, tal como ya funcionaba antes.
    });
  }

  document.getElementById('cita-toggle-nuevo').onclick = function () {
    var bloque = document.getElementById('cita-vehiculo-nuevo');
    var seEstaMostrando = bloque.hidden; // antes de togglear
    bloque.hidden = !bloque.hidden;
    if (seEstaMostrando) {
      intentarAutocompletarVehiculoNuevo(document.getElementById('cita-patente').value.trim().toUpperCase());
    }
  };

  // Al escribir una patente completa en "Nueva cita", se busca sola (base del taller y, si no
  // está, registro nacional) — igual que en mantenciones. Si el auto ya existe se muestra quién
  // es; si es nuevo se abre el bloque de datos con marca/modelo/año ya rellenados. La consulta
  // al registro nacional se hace una sola vez por patente tecleada (cuesta plata).
  var ultimaPatenteBuscadaCita = '';
  var timerBuscaPatenteCita = null;
  function buscarPatenteCitaAuto(patente) {
    if (citaModoActual !== 'nueva' || patente === ultimaPatenteBuscadaCita) return;
    ultimaPatenteBuscadaCita = patente;
    var hint = document.getElementById('cita-patente-hint');
    hint.hidden = false;
    hint.textContent = 'Buscando el auto...';
    api('/vehiculos/buscar/' + encodeURIComponent(patente)).then(function (v) {
      if (document.getElementById('cita-patente').value.trim().toUpperCase() !== patente) return; // ya cambió
      var bloque = document.getElementById('cita-vehiculo-nuevo');
      if (v._origen === 'base') {
        bloque.hidden = true;
        hint.textContent = 'Ya registrado: ' + [v.marca, v.modelo, v.anio].filter(Boolean).join(' ') + (v.cliente_nombre ? ' — ' + v.cliente_nombre : '');
        return;
      }
      hint.textContent = 'Auto nuevo identificado: ' + [v.marca, v.modelo, v.anio].filter(Boolean).join(' ') + '. Completa el cliente abajo.';
      bloque.hidden = false;
      intentarAutocompletarVehiculoNuevo(patente);
    }).catch(function () {
      if (document.getElementById('cita-patente').value.trim().toUpperCase() !== patente) return;
      // No está en ninguna parte: se abre el bloque para completarlo a mano.
      document.getElementById('cita-vehiculo-nuevo').hidden = false;
      hint.textContent = 'Patente nueva: no se pudo identificar sola, completa los datos del auto.';
    });
  }

  document.getElementById('cita-patente').addEventListener('input', function () {
    var inp = this;
    clearTimeout(timerCitaPatente);
    timerCitaPatente = setTimeout(function () { llenarDatalistCita(inp.value.trim()); }, 300);
    clearTimeout(timerBuscaPatenteCita);
    var p = inp.value.trim().toUpperCase();
    if (p.length < 5) {
      ultimaPatenteBuscadaCita = '';
      document.getElementById('cita-patente-hint').hidden = true;
      return;
    }
    timerBuscaPatenteCita = setTimeout(function () { buscarPatenteCitaAuto(p); }, 700);
  });

  function llenarDatalistCita(q) {
    var dl = document.getElementById('cita-dl-patente');
    if (!q) { dl.innerHTML = ''; return; }
    api('/vehiculos?q=' + encodeURIComponent(q)).then(function (lista) {
      dl.innerHTML = lista.slice(0, 12).map(function (v) {
        var etiqueta = (v.marca || '') + ' ' + (v.modelo || '') + (v.cliente_nombre ? ' — ' + v.cliente_nombre : '');
        return '<option value="' + escapeHtml(v.patente) + '">' + escapeHtml(etiqueta.trim()) + '</option>';
      }).join('');
    }).catch(function () {});
  }

  document.getElementById('cita-guardar').onclick = function () {
    var bahiaId = Number(document.getElementById('cita-bahia-id').value);
    var fecha = document.getElementById('cita-fecha').value;
    var horaInicio = document.getElementById('cita-hora-inicio').value;
    var horaFin = document.getElementById('cita-hora-fin').value;
    var nota = document.getElementById('cita-nota').value.trim();

    if (!ingresoDirecto && !fecha) { avisar('Escoge la fecha.', true); return; }
    if (!ingresoDirecto && !horaInicio) { avisar('Escoge la hora de inicio.', true); return; }

    // Mientras se guarda (puede tardar unos segundos si hay que mandar el correo de aviso), el
    // botón se deshabilita y avisa "Guardando..." — así nunca se ve "pegado" sin ninguna señal,
    // aunque la respuesta se demore lo que dura el intento de envío del correo.
    var btnGuardar = document.getElementById('cita-guardar');
    var textoOriginalBtn = btnGuardar.textContent;
    function terminarGuardado() {
      btnGuardar.disabled = false;
      btnGuardar.textContent = textoOriginalBtn;
    }
    btnGuardar.disabled = true;
    btnGuardar.textContent = 'Guardando...';

    if (citaModoActual === 'nueva') {
      var patente = document.getElementById('cita-patente').value.trim().toUpperCase();
      if (!patente) { avisar('Escribe la patente del vehículo.', true); terminarGuardado(); return; }
      var bloqueNuevo = document.getElementById('cita-vehiculo-nuevo');
      var incluyeDatosNuevos = !bloqueNuevo.hidden;

      var promesaBody = incluyeDatosNuevos
        ? valorFinalDeSelect('cita-nv-marca', 'marcas').then(function (marca) {
            return {
              bahia_id: bahiaId, patente: patente, fecha: fecha, hora_inicio: horaInicio, hora_fin: horaFin, nota: nota, ingresar_ahora: ingresoDirecto,
              marca: marca,
              modelo: document.getElementById('cita-nv-modelo').value.trim(),
              anio: document.getElementById('cita-nv-anio').value.trim(),
              combustible: document.getElementById('cita-nv-combustible').value,
              motor: document.getElementById('cita-nv-motor').value.trim(),
              clienteId: clienteIdElegido('cita') || undefined,
              clienteNombre: document.getElementById('cita-nv-cliente').value.trim(),
              clienteCorreo: document.getElementById('cita-nv-correo').value.trim(),
              clienteTelefono: document.getElementById('cita-nv-telefono').value.trim(),
            };
          })
        : Promise.resolve({ bahia_id: bahiaId, patente: patente, fecha: fecha, hora_inicio: horaInicio, hora_fin: horaFin, nota: nota, ingresar_ahora: ingresoDirecto });

      var leadParaMarcar = citaLeadId;
      if (leadParaMarcar) promesaBody = promesaBody.then(function (b) { b.leadId = leadParaMarcar; return b; });
      promesaBody.then(function (body) {
        return api('/citas', { method: 'POST', body: body });
      }).then(function (r) {
        var msg = ingresoDirecto ? 'Auto ingresado al elevador.' : 'Cita agendada.';
        // Antes, si el correo no se enviaba, simplemente no se decía nada — el backend ya
        // manda un "motivo" (ej. "No se pudo determinar el correo del cliente.") pero se
        // descartaba en silencio. Ahora se muestra siempre, para que quede claro por qué no
        // llegó el aviso al cliente (agregado 15-sep-2026, a pedido del usuario).
        if (r && r.correo) {
          msg += r.correo.enviado
            ? ' Se le envió un correo al cliente avisándole.'
            : ' ' + (r.correo.motivo || 'No se pudo enviar el correo al cliente.');
        }
        var archivoTab = ingresoDirecto && document.getElementById('cita-tablero').files[0];
        if (archivoTab && r && r.id) subirFotoTablero(r.id, archivoTab);
        avisar(msg);
        if (leadParaMarcar) {
          api('/leads/' + leadParaMarcar, { method: 'PATCH', body: { estado: 'agendado' } })
            .then(function () { if (!document.getElementById('vista-leads').hidden) cargarLeads(); actualizarBadgeLeads(); }).catch(function () {});
        }
        cerrarModalCita();
        cargarCalendarioSemana();
        cargarCitasPendientes();
        if (ingresoDirecto) cargarBahias();
      }).catch(function (e) {
        var mensajeError = e.message || 'No se pudo agendar la cita.';
        avisar(mensajeError, true);
        // Si el vehículo no estaba registrado y todavía no se mostraba el bloque para
        // completarlo, lo revelamos automáticamente para que el usuario no se quede perdido.
        if (!incluyeDatosNuevos && /no está registrada todavía/.test(mensajeError)) {
          bloqueNuevo.hidden = false;
          intentarAutocompletarVehiculoNuevo(patente);
        }
      }).then(terminarGuardado, terminarGuardado);
    } else {
      var id = document.getElementById('cita-id').value;
      api('/citas/' + id, {
        method: 'PUT',
        body: { bahia_id: bahiaId, fecha: fecha, hora_inicio: horaInicio, hora_fin: horaFin, nota: nota },
      })
        .then(function () { avisar('Cita actualizada.'); cerrarModalCita(); cargarBahias(); cargarCalendarioSemana(); })
        .catch(function (e) { avisar(e.message || 'No se pudo actualizar la cita.', true); })
        .then(terminarGuardado, terminarGuardado);
    }
  };

  document.getElementById('cita-eliminar').onclick = function () {
    if (!window.confirm('¿Cancelar esta cita? Se quitará de la agenda.')) return;
    var id = document.getElementById('cita-id').value;
    api('/citas/' + id, { method: 'DELETE' })
      .then(function () {
        avisar('Cita cancelada y quitada de la agenda.');
        cerrarModalCita(); cargarBahias(); cargarCalendarioSemana(); cargarCitasPendientes();
        if (!document.getElementById('vista-leads').hidden) cargarLeads();
      })
      .catch(function (e2) { avisar(e2.message || 'No se pudo cancelar la cita.', true); });
  };

  document.getElementById('cita-no-llego').onclick = function (e) {
    var btn = e.currentTarget;
    if (btn.getAttribute('data-confirmar') !== '1') {
      btn.setAttribute('data-confirmar', '1');
      btn.textContent = '¿Seguro? Sí, no llegó';
      clearTimeout(btn._t);
      btn._t = setTimeout(function () { btn.removeAttribute('data-confirmar'); btn.textContent = 'Cliente no llegó'; }, 3000);
      return;
    }
    var id = document.getElementById('cita-id').value;
    api('/citas/' + id + '/no-show', { method: 'POST' })
      .then(function () {
        avisar('Marcado: el cliente no llegó.');
        cerrarModalCita();
        cargarBahias();
        cargarCalendarioSemana();
      })
      .catch(function (e2) { avisar(e2.message || 'No se pudo marcar.', true); });
  };

  // ---------- Simulador de mantención ----------
  // Paso 1 (lo que se construyó ahora): reconocer un auto por su patente. Si ya está en la
  // base del taller, se identifica al instante (marca/modelo/año/combustible/motor). Si no,
  // todavía no hay una fuente GRATUITA para identificar cualquier patente de Chile — se le
  // explica eso al usuario y se le ofrece completarlo a mano una sola vez, quedando guardado
  // para la próxima. El plan de mantención sugerido (paso 2) se construye después de esto.

  function buscarSimulador() {
    var patente = document.getElementById('sim-patente').value.trim().toUpperCase();
    var cont = document.getElementById('sim-resultado');
    if (!patente) { avisar('Escribe una patente para identificar.', true); return; }
    cont.innerHTML = '<p class="sin-mant">Buscando...</p>';
    api('/vehiculos/buscar/' + encodeURIComponent(patente))
      .then(function (v) { renderSimEncontrado(v); })
      .catch(function (e) {
        if (e.status === 404) {
          var consultoNacional = !!(e.data && e.data.consultoRegistroNacional);
          renderSimNoEncontrado(patente, consultoNacional);
          return;
        }
        cont.innerHTML = '<p class="sin-mant">' + escapeHtml(e.message || 'No se pudo buscar la patente.') + '</p>';
      });
  }
  document.getElementById('btn-sim-buscar').onclick = buscarSimulador;
  document.getElementById('sim-patente').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); buscarSimulador(); }
  });

  // Filtros sugeridos (agregado 11-sep-2026): junto con reconocer el auto, el Simulador
  // muestra qué filtro de aceite/aire/polen/combustible le corresponde, según DOS fuentes que
  // se muestran una junto a la otra sin elegir una por sobre la otra (así lo pidió el usuario):
  //   - "Nuestra experiencia": qué código le hemos puesto nosotros a autos parecidos antes
  //     (agrupado por marca+modelo+motor si hay datos así, o marca+modelo si no).
  //   - "Catálogo Mann Filter": lo que dice el catálogo del fabricante. Si el catálogo tiene más
  //     de un código posible para ese modelo (motorizaciones distintas que se parecen), se
  //     muestran TODOS con su motor/año de referencia — nunca se adivina uno solo cuando hay
  //     ambigüedad real, así el mecánico compara y elige.
  var FILTROS_SUGERIDOS_TIPOS = [
    { key: 'aceite', label: 'Filtro de aceite' },
    { key: 'aire', label: 'Filtro de aire' },
    { key: 'polen', label: 'Filtro de polen / cabina' },
    { key: 'combustible', label: 'Filtro de combustible' },
  ];

  function renderHistorialFuente(h) {
    if (!h || !h.candidatos || !h.candidatos.length) {
      return '<span class="sin-mant">sin historial todavía</span>';
    }
    var tierTxt = h.tier === 'marca_modelo_motor'
      ? 'autos con esta misma marca, modelo y motor'
      : 'autos con esta misma marca y modelo (motor distinto o sin dato)';
    var codigos = h.candidatos.map(function (c) {
      return '<code>' + escapeHtml(c.codigo) + '</code> (' + c.veces + (c.veces === 1 ? ' vez' : ' veces') + ')';
    }).join(', ');
    return codigos + '<br><span class="filtro-sugerido-tier">según ' + tierTxt + '</span>';
  }

  function renderMannFuente(m) {
    if (!m || !m.length) return '<span class="sin-mant">sin dato en el catálogo</span>';
    return m.map(function (c) {
      var detalle = [];
      if (c.motor) detalle.push('motor ' + escapeHtml(c.motor));
      if (c.anios) detalle.push('años ' + escapeHtml(c.anios));
      return '<code>' + escapeHtml(c.codigo) + '</code>' +
        (detalle.length ? ' <span class="filtro-sugerido-tier">(' + detalle.join(', ') + ')</span>' : '');
    }).join('<br>');
  }

  function renderFiltrosSugeridos(fs) {
    if (!fs) return '';
    var filas = FILTROS_SUGERIDOS_TIPOS.map(function (t) {
      var d = fs[t.key] || {};
      return (
        '<div class="filtro-sugerido-fila">' +
          '<div class="filtro-sugerido-nombre">' + t.label + '</div>' +
          '<div class="filtro-sugerido-fuente"><span class="filtro-sugerido-etiqueta">Nuestra experiencia:</span> ' + renderHistorialFuente(d.historial) + '</div>' +
          '<div class="filtro-sugerido-fuente"><span class="filtro-sugerido-etiqueta">Catálogo Mann Filter:</span> ' + renderMannFuente(d.mann) + '</div>' +
        '</div>'
      );
    }).join('');
    return '<div class="panel filtros-sugeridos"><h3>Filtros sugeridos</h3><div class="filtros-sugeridos-lista">' + filas + '</div></div>';
  }

  function renderSimEncontrado(v) {
    var cont = document.getElementById('sim-resultado');
    var combustibleTxt = v.combustible === 'diesel' ? 'Petróleo (diésel)' : 'Bencina';
    var yaRegistrado = v._origen === 'base';
    var notaOrigen = yaRegistrado
      ? '✅ Reconocido al instante: ya estaba registrado en tu base del taller.'
      : '🌐 Identificado en el registro nacional de vehículos de Chile — todavía NO está registrado como vehículo del taller ni aparece en "Vehículos". Regístralo abajo recién cuando decidas darle un servicio.';
    var accionesHtml = yaRegistrado
      ? '<div class="acciones-form"><button class="btn btn-secundario" id="sim-ver-vehiculo" type="button">Ver su historial en Vehículos</button></div>'
      : (
          '<div class="grid-2" style="margin-top:14px">' +
            '<div class="campo"><label for="sim-reg-cliente">Nombre cliente (opcional)</label><input id="sim-reg-cliente" type="text" placeholder="Juan Pérez" /></div>' +
            '<div class="campo"><label for="sim-reg-correo">Correo (opcional)</label><input id="sim-reg-correo" type="email" placeholder="juan@correo.com" /></div>' +
          '</div>' +
          '<div class="campo"><label for="sim-reg-telefono">WhatsApp (opcional)</label><input id="sim-reg-telefono" type="tel" placeholder="+56 9 1234 5678" /></div>' +
          '<div class="acciones-form"><button class="btn btn-primario" id="btn-sim-registrar" type="button">Registrar este vehículo en el taller</button></div>'
        );
    cont.innerHTML =
      '<div class="panel">' +
        '<div class="patente-badge">' + escapeHtml(v.patente) + '</div>' +
        '<div class="sim-datos">' +
          '<div><strong>Marca y modelo:</strong> ' + escapeHtml((v.marca || '—') + ' ' + (v.modelo || '')) + '</div>' +
          '<div><strong>Año:</strong> ' + escapeHtml(v.anio || '—') + '</div>' +
          '<div><strong>Combustible:</strong> ' + combustibleTxt + '</div>' +
          '<div><strong>Motor:</strong> ' + escapeHtml(v.motor || 'No registrado todavía') + '</div>' +
          '<div><strong>VIN / chasis:</strong> ' + escapeHtml(v.vin || 'No registrado todavía') + '</div>' +
          (v.cliente_nombre ? '<div><strong>Cliente:</strong> ' + escapeHtml(v.cliente_nombre) + '</div>' : '') +
        '</div>' +
        '<p class="nota-registro">' + notaOrigen + '</p>' +
        accionesHtml +
      '</div>' +
      renderFiltrosSugeridos(v.filtrosSugeridos);

    if (yaRegistrado) {
      document.getElementById('sim-ver-vehiculo').onclick = function () {
        document.getElementById('buscar').value = v.patente;
        mostrarVista('vehiculos');
        cargarVehiculos();
      };
    } else {
      ligarBuscadorCliente('sim', { nombre: 'sim-reg-cliente', correo: 'sim-reg-correo', telefono: 'sim-reg-telefono' });
      document.getElementById('btn-sim-registrar').onclick = function () { registrarVehiculoIdentificado(v); };
    }
  }

  // Guarda de verdad como vehículo del taller un auto que el Simulador identificó (vía la
  // base propia ya lo tendría con _origen 'base'; esto solo aplica a 'api_nacional_sin_registrar').
  // Es la acción explícita que el usuario pidió: que un auto NO se agregue solo porque alguien
  // lo buscó, sino recién cuando de verdad se decide darle servicio en el taller.
  function registrarVehiculoIdentificado(v) {
    var elCliente = document.getElementById('sim-reg-cliente');
    var elCorreo = document.getElementById('sim-reg-correo');
    var body = {
      patente: v.patente,
      marca: v.marca || '',
      modelo: v.modelo || '',
      anio: v.anio || '',
      combustible: v.combustible || 'bencina',
      motor: v.motor || '',
      vin: v.vin || '',
      clienteId: clienteIdElegido('sim') || undefined,
      clienteNombre: elCliente ? elCliente.value.trim() : '',
      clienteCorreo: elCorreo ? elCorreo.value.trim() : '',
      clienteTelefono: document.getElementById('sim-reg-telefono') ? document.getElementById('sim-reg-telefono').value.trim() : '',
    };
    api('/vehiculos', { method: 'POST', body: body }).then(function () {
      avisar('Vehículo registrado en el taller.');
      buscarSimulador(); // refresca -> ahora viene de la base real (_origen: 'base')
    }).catch(function (e) { avisar(e.message || 'No se pudo registrar el vehículo.', true); });
  }

  function renderSimNoEncontrado(patente, consultoRegistroNacional) {
    var cont = document.getElementById('sim-resultado');
    var explicacion = consultoRegistroNacional
      ? 'Se buscó en tu base del taller Y en el registro nacional de vehículos de Chile, y ninguno de los dos la tiene registrada — puede ser una patente muy nueva, provisoria, o de un tipo de vehículo que el registro no cubre. Complétala a mano esta vez y quedará guardada — la próxima vez que la escribas aquí, se reconocerá al instante.'
      : 'Identificar automáticamente CUALQUIER patente de Chile (no solo las que ya tienes) requiere el servicio externo contratado — todavía no quedó configurado en este servidor. Por ahora complétalo a mano esta vez y quedará guardado — la próxima vez que escribas esta patente aquí, se reconocerá al instante.';
    cont.innerHTML =
      '<div class="panel">' +
        '<p class="bahia-disponible-txt">No encontramos <strong>' + escapeHtml(patente) + '</strong>.</p>' +
        '<div class="bahia-nota">' + explicacion + '</div>' +
        '<div class="grid-3" style="margin-top:14px">' +
          '<div class="campo"><label for="sim-marca">Marca</label>' +
            '<select id="sim-marca"></select>' +
            '<input id="sim-marca-nueva" type="text" placeholder="Nombre de la marca nueva" hidden style="margin-top:6px" />' +
          '</div>' +
          '<div class="campo"><label for="sim-modelo">Modelo</label><input id="sim-modelo" type="text" placeholder="Corolla" /></div>' +
          '<div class="campo"><label for="sim-anio">Año</label><input id="sim-anio" type="text" placeholder="2020" inputmode="numeric" /></div>' +
        '</div>' +
        '<div class="grid-2">' +
          '<div class="campo"><label for="sim-combustible">Combustible</label>' +
            '<select id="sim-combustible"><option value="bencina">Bencina</option><option value="diesel">Petróleo (diésel)</option></select>' +
          '</div>' +
          '<div class="campo"><label for="sim-motor">Motor</label><input id="sim-motor" type="text" placeholder="Ej: 1.4T" /></div>' +
        '</div>' +
        '<div class="grid-2">' +
          '<div class="campo"><label for="sim-vin">VIN / chasis (opcional)</label><input id="sim-vin" type="text" placeholder="Ej: 9BWZZZ377VT004251" style="text-transform:uppercase" /></div>' +
        '</div>' +
        '<div class="acciones-form"><button class="btn btn-primario" id="btn-sim-guardar" type="button">Guardar e identificar</button></div>' +
      '</div>';

    document.getElementById('sim-marca').innerHTML = opcionesSelect(marcasCache, '', '+ Agregar marca nueva...');
    ligarSelectNuevo('sim-marca');
    document.getElementById('btn-sim-guardar').onclick = function () { guardarSimNuevo(patente); };
  }

  function guardarSimNuevo(patente) {
    valorFinalDeSelect('sim-marca', 'marcas').then(function (marca) {
      var body = {
        patente: patente,
        marca: marca,
        modelo: document.getElementById('sim-modelo').value.trim(),
        anio: document.getElementById('sim-anio').value.trim(),
        combustible: document.getElementById('sim-combustible').value,
        motor: document.getElementById('sim-motor').value.trim(),
        vin: document.getElementById('sim-vin').value.trim(),
      };
      return api('/vehiculos', { method: 'POST', body: body }).then(function () {
        avisar('Auto guardado e identificado.');
        renderSimEncontrado(Object.assign({ patente: patente }, body));
        buscarSimulador(); // refresca con el registro real ya guardado (incluye id, etc.)
      });
    }).catch(function (e) { avisar(e.message || 'No se pudo guardar el auto.', true); });
  }

  // ---------- Gestionar equipo (solo admin) ----------
  document.getElementById('btn-equipo').onclick = function () { mostrarVista('equipo'); };
  function cargarEquipo() {
    api('/usuarios').then(function (lista) {
      var filas = lista.map(function (u) {
        var acc = u.rol === 'admin'
          ? 'Todo'
          : '<label style="margin-right:10px"><input type="checkbox" data-acc="taller" data-uid="' + u.id + '"' + (u.acceso_taller ? ' checked' : '') + ' /> Taller</label>' +
            '<label style="margin-right:10px"><input type="checkbox" data-acc="leads" data-uid="' + u.id + '"' + (u.acceso_leads ? ' checked' : '') + ' /> Leads</label>' +
            '<label>Agenda <select data-agenda-nivel data-uid="' + u.id + '">' +
              '<option value="editar"' + (u.acceso_agenda && !u.agenda_solo_ver ? ' selected' : '') + '>Ver y editar</option>' +
              '<option value="ver"' + (u.acceso_agenda && u.agenda_solo_ver ? ' selected' : '') + '>Solo ver</option>' +
              '<option value="no"' + (!u.acceso_agenda ? ' selected' : '') + '>Sin acceso</option></select></label>';
        var AVISOS = [['agendado', 'Agendan un auto'], ['ingresado', 'Toman un auto'], ['listo', 'Terminan un auto'], ['por_entregar', 'Dejan un auto pendiente de entrega'], ['entregado', 'Entregan un auto'], ['confirmacion', 'Cliente responde'], ['lead', 'Llegan leads de la web']];
        var avisosHtml = '<div class="avisos-lista">' + AVISOS.map(function (a) {
          return '<label><input type="checkbox" data-aviso="' + a[0] + '" data-uid="' + u.id + '"' + ((u.avisos || []).indexOf(a[0]) >= 0 ? ' checked' : '') + ' /> ' + a[1] + '</label>';
        }).join('') + '</div>' +
          '<div style="font-size:12px;color:var(--gray-3);margin-top:4px">' + (u.celulares ? u.celulares + (u.celulares === 1 ? ' celular activado' : ' celulares activados') : 'Aún no activa avisos en su celular') + '</div>';
        return '<tr>' +
          '<td>' + escapeHtml(u.nombre) + (u.es_supremo ? ' <span class="badge-supremo">Supremo</span>' : '') + '</td>' +
          '<td>' + escapeHtml(u.correo) + '</td>' +
          '<td>' + (u.es_supremo ? 'Administrador supremo' : u.rol === 'admin' ? 'Administrador' : 'Mecánico / recepción') + '</td>' +
          '<td>' + acc + '</td>' +
          '<td>' + avisosHtml + '</td>' +
          '<td>' + (u.activo ? '' : '<span class="badge-inactivo">Desactivada</span>') +
            (u.id !== usuarioActual.id && !u.es_supremo
              ? '<button class="btn-texto" data-id="' + u.id + '" data-activo="' + (u.activo ? '0' : '1') + '">' + (u.activo ? 'Desactivar' : 'Activar') + '</button>'
              : '') +
            (usuarioActual.es_supremo
              ? '<button class="btn-texto" data-datos="' + u.id + '" data-nombre="' + escapeHtml(u.nombre) + '" data-correo="' + escapeHtml(u.correo) + '">Cambiar correo</button>' +
                '<button class="btn-texto" data-clave="' + u.id + '" data-nombre="' + escapeHtml(u.nombre) + '">Cambiar clave</button>'
              : '') +
          '</td>' +
        '</tr>';
      }).join('');
      document.getElementById('tabla-equipo-wrap').innerHTML =
        '<table class="usuarios"><thead><tr><th>Nombre</th><th>Correo</th><th>Rol</th><th>Acceso</th><th>Le llegan avisos de</th><th></th></tr></thead><tbody>' + filas + '</tbody></table>';
      document.querySelectorAll('#tabla-equipo-wrap select[data-agenda-nivel]').forEach(function (sel) {
        var previo = sel.value;
        sel.onchange = function () {
          api('/usuarios/' + sel.getAttribute('data-uid') + '/acceso', { method: 'PUT', body: { agenda_nivel: sel.value } })
            .then(function () { previo = sel.value; avisar('Acceso a la agenda actualizado.'); })
            .catch(function (e) { sel.value = previo; avisar(e.message || 'No se pudo actualizar el acceso.', true); });
        };
      });
      document.querySelectorAll('#tabla-equipo-wrap input[data-aviso]').forEach(function (chk) {
        chk.onchange = function () {
          var uid = chk.getAttribute('data-uid');
          var marcados = Array.prototype.map.call(
            document.querySelectorAll('#tabla-equipo-wrap input[data-aviso][data-uid="' + uid + '"]:checked'),
            function (x) { return x.getAttribute('data-aviso'); });
          api('/usuarios/' + uid + '/avisos', { method: 'PUT', body: { avisos: marcados } })
            .then(function () { avisar('Avisos actualizados.'); })
            .catch(function (e) { chk.checked = !chk.checked; avisar(e.message || 'No se pudieron actualizar los avisos.', true); });
        };
      });
      document.querySelectorAll('#tabla-equipo-wrap input[data-acc]').forEach(function (chk) {
        chk.onchange = function () {
          var body = {};
          body['acceso_' + chk.getAttribute('data-acc')] = chk.checked;
          api('/usuarios/' + chk.getAttribute('data-uid') + '/acceso', { method: 'PUT', body: body })
            .then(function () { avisar('Acceso actualizado.'); })
            .catch(function (e) { chk.checked = !chk.checked; avisar(e.message || 'No se pudo actualizar el acceso.', true); });
        };
      });
      // Cambiar la clave de cualquier cuenta (solo el administrador supremo): formulario en la misma fila.
      document.querySelectorAll('#tabla-equipo-wrap button[data-clave]').forEach(function (b) {
        b.onclick = function () {
          var celda = b.parentNode;
          var uid = b.getAttribute('data-clave');
          celda.innerHTML = '<div class="clave-form"><input type="text" class="clave-input" placeholder="Nueva clave (mín. 6)" autocomplete="off" autocapitalize="off" spellcheck="false" />' +
            '<button class="btn btn-primario clave-ok" type="button">Guardar</button>' +
            '<button class="btn-texto clave-cancelar" type="button">Cancelar</button></div>';
          var inp = celda.querySelector('.clave-input');
          inp.focus();
          celda.querySelector('.clave-cancelar').onclick = cargarEquipo;
          celda.querySelector('.clave-ok').onclick = function () {
            var clave = inp.value;
            if (clave.length < 6) { avisar('La clave debe tener al menos 6 caracteres.', true); return; }
            api('/usuarios/' + uid + '/password', { method: 'PUT', body: { password: clave } })
              .then(function (r) { avisar('Clave de ' + (r && r.nombre ? r.nombre : 'la cuenta') + ' cambiada.'); cargarEquipo(); })
              .catch(function (e) { avisar(e.message || 'No se pudo cambiar la clave.', true); });
          };
        };
      });
      // Cambiar correo y nombre de cualquier cuenta (solo el administrador supremo).
      document.querySelectorAll('#tabla-equipo-wrap button[data-datos]').forEach(function (b) {
        b.onclick = function () {
          var celda = b.parentNode;
          var uid = b.getAttribute('data-datos');
          celda.innerHTML = '<div class="clave-form"><input type="text" class="clave-input dato-nombre" placeholder="Nombre" autocomplete="off" />' +
            '<input type="email" class="clave-input dato-correo" placeholder="Correo" autocomplete="off" autocapitalize="off" spellcheck="false" />' +
            '<button class="btn btn-primario dato-ok" type="button">Guardar</button>' +
            '<button class="btn-texto dato-cancelar" type="button">Cancelar</button></div>';
          var iN = celda.querySelector('.dato-nombre'), iC = celda.querySelector('.dato-correo');
          iN.value = b.getAttribute('data-nombre') || '';
          iC.value = b.getAttribute('data-correo') || '';
          iC.focus();
          celda.querySelector('.dato-cancelar').onclick = cargarEquipo;
          celda.querySelector('.dato-ok').onclick = function () {
            api('/usuarios/' + uid + '/datos', { method: 'PUT', body: { nombre: iN.value, correo: iC.value } })
              .then(function (r) {
                if (uid === String(usuarioActual.id)) { usuarioActual.correo = r.correo; usuarioActual.nombre = r.nombre; }
                avisar('Datos de ' + r.nombre + ' actualizados. Entra con ' + r.correo + '.');
                cargarEquipo();
              })
              .catch(function (e) { avisar(e.message || 'No se pudo cambiar el correo.', true); });
          };
        };
      });
      document.querySelectorAll('#tabla-equipo-wrap button[data-id]').forEach(function (b) {
        b.onclick = function () {
          api('/usuarios/' + b.getAttribute('data-id') + '/activo', { method: 'PUT', body: { activo: b.getAttribute('data-activo') === '1' } })
            .then(cargarEquipo)
            .catch(function (e) { avisar(e.message || 'No se pudo actualizar.', true); });
        };
      });
    }).catch(function (e) { avisar(e.message || 'No se pudo cargar el equipo.', true); });
  }
  document.getElementById('btn-crear-usuario').onclick = function () {
    var body = {
      nombre: document.getElementById('eq-nombre').value.trim(),
      correo: document.getElementById('eq-correo').value.trim(),
      rol: document.getElementById('eq-rol').value,
      accesoTaller: document.getElementById('eq-acc-taller').checked,
      agendaNivel: document.getElementById('eq-acc-agenda').value,
      password: document.getElementById('eq-password').value,
    };
    api('/usuarios', { method: 'POST', body: body }).then(function () {
      ['eq-nombre', 'eq-correo', 'eq-password'].forEach(function (id) { document.getElementById(id).value = ''; });
      avisar('Cuenta creada.');
      cargarEquipo();
    }).catch(function (e) { avisar(e.message || 'No se pudo crear la cuenta.', true); });
  };

  // ---------- Estadísticas (solo admin) ----------
  document.getElementById('btn-estadisticas').onclick = function () { mostrarVista('estadisticas'); };

  function kpiCard(valor, label, sub) {
    return '<div class="kpi-card"><div class="kpi-valor">' + valor + '</div>' +
      '<div class="kpi-label">' + escapeHtml(label) + '</div>' +
      (sub ? '<div class="kpi-sub">' + escapeHtml(sub) + '</div>' : '') +
    '</div>';
  }

  function rankingHtml(items) {
    if (!items.length) return '<p class="sin-mant">Sin datos todavía.</p>';
    var max = Math.max.apply(null, items.map(function (it) { return it.cantidad; })) || 1;
    return '<ul class="ranking">' + items.map(function (it) {
      var ancho = Math.max(4, Math.round((it.cantidad / max) * 100));
      var extra = it.porcentaje != null ? ' (' + it.porcentaje + '%)' : '';
      return '<li>' +
        '<span class="rk-nombre" title="' + escapeHtml(it.etiqueta) + '">' + escapeHtml(it.etiqueta) + '</span>' +
        '<span class="rk-barra-wrap"><span class="rk-barra" style="width:' + ancho + '%"></span></span>' +
        '<span class="rk-cantidad">' + it.cantidad + extra + '</span>' +
      '</li>';
    }).join('') + '</ul>';
  }

  function mesBonito(mes) {
    var meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
    var p = String(mes).split('-');
    if (p.length !== 2) return mes;
    var idx = Number(p[1]) - 1;
    return (meses[idx] || p[1]) + ' ' + p[0];
  }

  function cargarEstadisticas() {
    var cont = document.getElementById('estadisticas-contenido');
    cont.innerHTML = '<p class="sin-mant">Calculando...</p>';
    api('/estadisticas').then(function (d) {
      var html = '';

      html += '<div class="kpi-grid">' +
        kpiCard(d.totales.vehiculos, 'Vehículos registrados') +
        kpiCard(d.totales.mantenciones, 'Mantenciones registradas') +
        kpiCard(d.totales.promedio_mantenciones_por_vehiculo, 'Mantenciones promedio por vehículo') +
        kpiCard(
          d.clientes_recurrentes.porcentaje_sobre_total_vehiculos + '%',
          'Patentes con más de 1 mantención',
          d.clientes_recurrentes.vehiculos_con_mas_de_una + ' de ' + d.totales.vehiculos + ' patentes registradas'
        ) +
        kpiCard(
          d.clientes_recurrentes.porcentaje_sobre_atendidos + '%',
          'Tasa de repetición de clientes atendidos',
          d.clientes_recurrentes.vehiculos_con_mas_de_una + ' de ' + d.clientes_recurrentes.vehiculos_con_alguna_mantencion + ' con historial volvieron'
        ) +
        kpiCard(d.totales.vehiculos_sin_mantencion, 'Vehículos sin ninguna mantención aún') +
        kpiCard(Number(d.kilometraje_promedio).toLocaleString('es-CL') + ' km', 'Kilometraje promedio en mantenciones') +
      '</div>';

      html += '<div class="stat-bloque"><h4>Marca más repetida</h4>' +
        rankingHtml(d.marcas_top.map(function (m) { return { etiqueta: m.marca, cantidad: m.cantidad, porcentaje: m.porcentaje }; })) +
      '</div>';

      if (d.modelos_top.length) {
        html += '<div class="stat-bloque"><h4>Marca y modelo más repetidos</h4>' +
          rankingHtml(d.modelos_top.map(function (m) { return { etiqueta: m.marca + ' ' + m.modelo, cantidad: m.cantidad }; })) +
        '</div>';
      }

      html += '<div class="stat-bloque"><h4>Combustible de los vehículos</h4>' +
        rankingHtml(d.combustible.map(function (c) {
          return { etiqueta: c.combustible === 'diesel' ? 'Petróleo (diésel)' : 'Bencina', cantidad: c.cantidad, porcentaje: c.porcentaje };
        })) +
      '</div>';

      html += '<div class="stat-bloque"><h4>Filtros más cambiados</h4>' +
        rankingHtml(d.filtros_cambiados.map(function (f) { return { etiqueta: f.filtro, cantidad: f.cantidad }; })) +
      '</div>';

      if (d.codigos_repuesto_top.length) {
        html += '<div class="stat-bloque"><h4>Códigos de repuesto más usados</h4>' +
          rankingHtml(d.codigos_repuesto_top.map(function (c) { return { etiqueta: c.codigo, cantidad: c.cantidad }; })) +
        '</div>';
      }

      if (d.tecnicos_top.length) {
        html += '<div class="stat-bloque"><h4>Técnicos con más mantenciones registradas</h4>' +
          rankingHtml(d.tecnicos_top.map(function (t) { return { etiqueta: t.tecnico, cantidad: t.cantidad }; })) +
        '</div>';
      }

      html += '<div class="kpi-grid">' +
        kpiCard(
          '$' + Number(d.costos.total_clp).toLocaleString('es-CL'),
          'Total facturado registrado',
          d.costos.mantenciones_con_costo_registrado + ' mantenciones con costo ingresado'
        ) +
        kpiCard('$' + Number(d.costos.promedio_clp).toLocaleString('es-CL'), 'Ticket promedio por mantención') +
      '</div>';

      if (d.mantenciones_por_mes.length) {
        html += '<div class="stat-bloque"><h4>Mantenciones por mes (últimos 6 meses)</h4>' +
          rankingHtml(d.mantenciones_por_mes.map(function (m) { return { etiqueta: mesBonito(m.mes), cantidad: m.cantidad }; })) +
        '</div>';
      }

      cont.innerHTML = html;
    }).catch(function (e) {
      cont.innerHTML = '<p class="sin-mant">' + escapeHtml(e.message || 'No se pudieron cargar las estadísticas.') + '</p>';
    });
  }

  // ---------- Configuración: marcas y técnicos (solo admin gestiona/borra) ----------
  function renderListaConfig(contId, items, tipo) {
    var cont = document.getElementById(contId);
    if (!items.length) { cont.innerHTML = '<p class="sin-mant">Sin datos todavía.</p>'; return; }
    var ordenada = items.slice().sort(function (a, b) { return a.nombre.localeCompare(b.nombre, 'es'); });
    cont.innerHTML = '<div class="config-lista">' + ordenada.map(function (it) {
      return '<div class="config-item"><span>' + escapeHtml(it.nombre) + '</span>' +
        '<button class="btn-texto" data-id="' + it.id + '" data-tipo="' + tipo + '">Eliminar</button></div>';
    }).join('') + '</div>';
    cont.querySelectorAll('button[data-id]').forEach(function (b) {
      b.onclick = function () { eliminarDeConfig(b.getAttribute('data-tipo'), Number(b.getAttribute('data-id'))); };
    });
  }

  function cargarPanelConfiguracion() {
    cargarListasConfig().then(function () {
      renderListaConfig('lista-marcas-config', marcasCache, 'marcas');
      renderListaConfig('lista-tecnicos-config', tecnicosCache, 'tecnicos');
    }).catch(function (e) { avisar(e.message || 'No se pudieron cargar las listas.', true); });
  }

  function eliminarDeConfig(tipo, id) {
    api('/configuracion/' + tipo + '/' + id, { method: 'DELETE' }).then(function () {
      cargarPanelConfiguracion();
    }).catch(function (e) { avisar(e.message || 'No se pudo eliminar.', true); });
  }

  document.getElementById('btn-configuracion').onclick = function () { mostrarVista('configuracion'); };
  document.getElementById('btn-agregar-marca').onclick = function () {
    var inp = document.getElementById('config-marca-nueva');
    var nombre = inp.value.trim();
    if (!nombre) return;
    api('/configuracion/marcas', { method: 'POST', body: { nombre: nombre } }).then(function () {
      inp.value = '';
      cargarPanelConfiguracion();
    }).catch(function (e) { avisar(e.message || 'No se pudo agregar.', true); });
  };
  document.getElementById('btn-agregar-tecnico').onclick = function () {
    var inp = document.getElementById('config-tecnico-nuevo');
    var nombre = inp.value.trim();
    if (!nombre) return;
    api('/configuracion/tecnicos', { method: 'POST', body: { nombre: nombre } }).then(function () {
      inp.value = '';
      cargarPanelConfiguracion();
    }).catch(function (e) { avisar(e.message || 'No se pudo agregar.', true); });
  };

  // ---------- Arranque ----------
  // ---------- App instalable (PWA) ----------
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () { navigator.serviceWorker.register('/sw.js').catch(function () {}); });
  }
  var promptInstalar = null;
  var btnInstalar = document.getElementById('btn-instalar');
  var yaEsApp = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  var esCelular = /iphone|ipad|ipod|android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
  if (btnInstalar && !yaEsApp) {
    if (esCelular) btnInstalar.hidden = false; // en iPhone no hay aviso automático: se muestran los pasos
    window.addEventListener('beforeinstallprompt', function (ev) {
      ev.preventDefault();
      promptInstalar = ev;
      btnInstalar.hidden = false;
    });
    btnInstalar.onclick = function () {
      if (promptInstalar) {
        promptInstalar.prompt();
        promptInstalar.userChoice.then(function () { promptInstalar = null; btnInstalar.hidden = !esCelular; });
      } else {
        window.location.href = '/instalar';
      }
    };
    window.addEventListener('appinstalled', function () { btnInstalar.hidden = true; });
  }

  // ---------- Resumen del día (solo administradores) ----------
  var RS_SVG = function (p, c, w) { return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="' + (c || '#fff') + '" stroke-width="' + (w || 2.2) + '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>'; };
  var RS_P = {
    car: '<path d="M5 16l1.5-5.5A2 2 0 0 1 8.4 9h7.2a2 2 0 0 1 1.9 1.5L19 16"/><path d="M3 16h18v3H3z"/>',
    ok: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    cal: '<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M9 3v4M15 3v4"/>',
    box: '<path d="M4 8l8-4 8 4v8l-8 4-8-4z"/><path d="M4 8l8 4 8-4M12 12v8"/>',
    bang: '<path d="M12 6v7"/><circle cx="12" cy="17.5" r="0.9" fill="#fff"/>',
    pulse: '<path d="M3 12h4l2-5 4 10 2-5h6"/>',
    clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
    ref: '<path d="M20 12a8 8 0 1 1-2.5-5.8"/><path d="M20 4v5h-5"/>'
  };
  var RS_ESTADO = {
    entregado: ['gy', 'Entregado'], listo: ['gr', 'Listo'], en_taller: ['or', 'En taller'], atrasado: ['am', 'Atrasado'],
    confirmo: ['gr', 'Confirmó'], sin_responder: ['gy', 'Sin responder'], no_puede: ['am', 'No puede'], no_llego: ['gy', 'No llegó']
  };
  function rsPill(color, txt) { return '<span class="rs-pill rs-c-' + color + '"><i></i>' + txt + '</span>'; }
  function rsLabel(t, bg, icono) {
    return '<div class="rs-label"><span class="rs-ic" style="background:' + bg + '">' + RS_SVG(icono) + '</span>' + t + '</div>';
  }
  function rsKpi(cls, ic, num, et, sub, ir) {
    return '<div class="rs-kpi ' + cls + '"' + (ir ? ' data-ir="' + ir + '" role="button" tabindex="0"' : '') + '><span class="rs-ic">' + RS_SVG(ic, cls === 'rs-k4' ? '#1A1310' : '#fff') + '</span>' +
      '<div class="rs-num">' + num + '</div><div class="rs-et">' + et + '</div><div class="rs-sub">' + sub + '</div></div>';
  }
  function fechaLarga(iso) {
    var p = String(iso).split('-');
    var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    var dias = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
    var meses = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    return dias[d.getDay()] + ' ' + d.getDate() + ' de ' + meses[d.getMonth()];
  }
  function pintarResumen(d) {
    var k = d.kpi;
    var h = '<div class="rs-wrap">' +
      '<div class="rs-top"><div><span class="rs-badge">ADMINISTRADOR</span><h2>Resumen</h2>' +
        '<div class="rs-fecha">' + fechaLarga(d.fecha) + ' · ' + escapeHtml(d.hora) + '</div></div>' +
        '<button type="button" class="rs-refrescar" id="rs-refrescar" aria-label="Actualizar">' + RS_SVG(RS_P.ref, '#fff').replace('width="18" height="18"', 'width="21" height="21"') + '</button></div>' +
      '<div class="rs-kpis">' +
        rsKpi('rs-k1', RS_P.car, k.ocupadas, 'En el taller', 'de ' + k.total_bahias + ' elevadores' + (k.en_espera ? ' · ' + k.en_espera + ' en espera' : ''), 'taller') +
        rsKpi('rs-k2', RS_P.ok, k.listos, 'Listos', 'esperando entrega', 'taller') +
        rsKpi('rs-k3', RS_P.cal, k.citas_hoy, 'Citas de hoy', k.por_llegar + ' por llegar', 'agenda') +
        rsKpi('rs-k4', RS_P.box, k.entregados, 'Entregados', k.entregados_sin_cita + (k.entregados_sin_cita === 1 ? ' sin cita previa' : ' sin cita previa')) +
      '</div>';

    h += '<div>' + rsLabel('Requiere atención', '#CF501A', RS_P.bang) + '<div class="rs-grupo rs-atencion">' +
      (d.atencion.length
        ? d.atencion.map(function (a) { return '<div class="rs-aviso"' + (a.ir ? ' data-ir="' + a.ir + '" role="button" tabindex="0"' : '') + '><span class="rs-ic">' + RS_SVG(RS_P.bang) + '</span><div>' + a.texto + '</div></div>'; }).join('')
        : '<div class="rs-ok">Todo en orden por ahora.</div>') +
      '</div></div>';

    h += '<div>' + rsLabel('Taller ahora', '#A93308', RS_P.pulse) + '<div class="rs-grupo">' +
      d.bahias.map(function (b) {
        if (!b.ocupada && b.tipo === 'espera') return '';
        if (!b.ocupada) return '<div class="rs-bahia-libre" data-ir="taller" role="button" tabindex="0"><span>' + escapeHtml(b.nombre) + '</span><span style="font-weight:600">Libre</span></div>';
        var cls = b.listo ? 'rs-gr' : 'rs-or';
        var detalle = b.tipo === 'espera' || b.tipo === 'entrega'
          ? (b.tipo === 'entrega' ? 'Pendiente de entrega hace ' : 'Lleva ') + escapeHtml(b.espera_txt) + (b.tipo === 'entrega' ? '' : ' en espera')
          : (b.listo
            ? 'Terminó a las ' + escapeHtml(b.listo_hora)
            : 'Ingresó a las ' + escapeHtml(b.desde));
        if (b.tareas_total) detalle += ' · ' + b.tareas_hechas + ' de ' + b.tareas_total + (b.tareas_total === 1 ? ' tarea' : ' tareas');
        return '<div class="rs-bahia ' + cls + '" data-ir="taller" data-bahia="' + b.id + '" role="button" tabindex="0"><div class="rs-barra-estado"></div><div class="rs-bahia-cuerpo">' +
          '<div class="rs-peq">' + escapeHtml(b.nombre) + (b.mecanico ? ' · ' + escapeHtml(b.mecanico) : '') + '</div>' +
          '<div>' + (b.tipo === 'espera' ? rsPill('gy', 'En espera') : (b.listo ? rsPill('gr', 'Listo para entregar') : rsPill('or', 'En trabajo'))) + '</div>' +
          '<div style="grid-column:1/3"><span class="rs-placa">' + escapeHtml(b.patente) + '</span><div style="font-size:15px;font-weight:500;margin-top:5px">' + escapeHtml(b.auto || '') + '</div></div>' +
          '<div class="rs-peq" style="grid-column:1/3">' + detalle + '</div></div></div>';
      }).join('') + '</div></div>';

    h += '<div>' + rsLabel('Citas de hoy', '#1A1310', RS_P.clock) + '<div class="rs-grupo">' +
      (d.citas.length
        ? d.citas.map(function (c) {
            var e = RS_ESTADO[c.estado] || ['gy', c.estado];
            return '<div class="rs-cita" data-ir="agenda" role="button" tabindex="0"><span class="rs-hora">' + escapeHtml(c.hora) + '</span>' +
              '<span style="min-width:0"><strong style="letter-spacing:.04em">' + escapeHtml(c.patente) + '</strong><span style="display:block;color:#6B5B52;font-size:13px">' + escapeHtml(c.auto || '') + '</span></span>' +
              rsPill(e[0], e[1]) + '</div>';
          }).join('')
        : '<div class="rs-vacio">No hay citas agendadas para hoy.</div>') + '</div></div>';

    h += '<div>' + rsLabel('Actividad', '#278A45', RS_P.ok) + '<div class="rs-grupo">' +
      (d.actividad.length
        ? d.actividad.map(function (a) {
            var col = a.tipo === 'listo' || (a.tipo === 'respuesta' && a.texto.indexOf('confirmó') >= 0) ? '#2F9E4F' : (a.tipo === 'entrega' ? '#9A8E86' : '#E8742F');
            return '<div class="rs-act"><span class="rs-pto" style="background:' + col + '"></span><span class="rs-hora">' + escapeHtml(a.hora) + '</span><span>' + a.texto + '</span></div>';
          }).join('')
        : '<div class="rs-vacio">Todavía no ha pasado nada hoy.</div>') + '</div></div>' +
      '</div>';
    document.getElementById('resumen-contenido').innerHTML = h;
    document.getElementById('rs-refrescar').onclick = cargarResumen;
    // Tocar un auto / elevador / tarjeta te lleva a la página correspondiente
    // (si tocas un elevador ocupado, llega ya desplegado).
    document.querySelectorAll('#resumen-contenido [data-ir]').forEach(function (el) {
      function ir() {
        var b = el.getAttribute('data-bahia');
        if (b) bahiaAbierta[b] = true;
        mostrarVista(el.getAttribute('data-ir'));
        window.scrollTo(0, 0);
      }
      el.onclick = ir;
      el.onkeydown = function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ir(); } };
    });
  }
  function cargarResumen() {
    api('/resumen').then(pintarResumen).catch(function (e) {
      var c = document.getElementById('resumen-contenido');
      if (!c.querySelector('.rs-wrap')) c.innerHTML = '<p class="sin-mant">' + escapeHtml(e.message || 'No se pudo cargar el resumen.') + '</p>';
    });
  }
  // La agenda también se actualiza sola (cada 30 s) si la estás mirando y no hay una ventana abierta.
  setInterval(function () {
    var v = document.getElementById('vista-agenda');
    var m = document.getElementById('modal-cita');
    if (v && !v.hidden && !document.hidden && usuarioActual && !(m && !m.hidden)) cargarCalendarioSemana();
  }, 30000);

  // Se refresca solo cada minuto mientras estás mirando el resumen.
  setInterval(function () {
    var v = document.getElementById('vista-resumen');
    if (v && !v.hidden && !document.hidden && usuarioActual) cargarResumen();
  }, 60000);

  // ---------- Notificaciones: activar / apagar en este celular ----------
  (function () {
    var btn = document.getElementById('btn-avisos');
    if (!btn || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return; // iPhone sin instalar, etc.
    function b64(base64) {
      var pad = '='.repeat((4 - base64.length % 4) % 4);
      var raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
      var out = new Uint8Array(raw.length);
      for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
      return out;
    }
    function pintar(activo) {
      btn.hidden = false;
      btn.classList.toggle('on', activo);
      btn.textContent = activo ? '🔔 Avisos ✓' : '🔔 Avisos';
    }
    function suscripcionActual() {
      return navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); });
    }
    function refrescar() {
      if (Notification.permission === 'denied') { btn.hidden = false; btn.classList.remove('on'); btn.textContent = '🔕 Bloqueados'; return; }
      suscripcionActual().then(function (s) { pintar(!!s); }).catch(function () {});
    }
    btn.onclick = function () {
      if (Notification.permission === 'denied') {
        avisar('Los avisos están bloqueados. Actívalos en los permisos del sitio, en la configuración del navegador.', true);
        return;
      }
      suscripcionActual().then(function (sub) {
        if (sub) {
          // Ya activo: se apaga en este celular.
          return api('/avisos/desuscribir', { method: 'POST', body: { endpoint: sub.endpoint } })
            .then(function () { return sub.unsubscribe(); })
            .then(function () { pintar(false); avisar('Avisos apagados en este celular.'); });
        }
        return Notification.requestPermission().then(function (perm) {
          if (perm !== 'granted') { refrescar(); throw new Error('No diste permiso para las notificaciones.'); }
          return api('/avisos/clave').then(function (r) {
            return navigator.serviceWorker.ready.then(function (reg) {
              return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(r.clave) });
            });
          }).then(function (nueva) {
            return api('/avisos/suscribir', { method: 'POST', body: nueva.toJSON() });
          }).then(function () {
            pintar(true);
            avisar('Avisos activados. Recibirás los que el administrador te haya asignado.');
            return api('/avisos/prueba', { method: 'POST' }).catch(function () {});
          });
        });
      }).catch(function (e) { avisar(e.message || 'No se pudieron activar los avisos.', true); });
    };
    window.__refrescarBotonAvisos = refrescar;
    refrescar();
  })();

  // ---------- Arrastrar hacia abajo para actualizar (como en cualquier app del celular) ----------
  (function () {
    var UMBRAL = 70, y0 = null, tirando = false, dist = 0;
    var aviso = document.createElement('div');
    aviso.setAttribute('aria-hidden', 'true');
    aviso.style.cssText = 'position:fixed;top:0;left:50%;transform:translate(-50%,-60px);z-index:9999;background:#1A1310;color:#fff;' +
      'font:600 14px Inter,system-ui,sans-serif;padding:10px 18px;border-radius:0 0 14px 14px;pointer-events:none;transition:transform .15s;';
    document.body.appendChild(aviso);
    // En iPhone, al tirar hacia abajo desde arriba la página "rebota" y el scroll pasa a ser
    // NEGATIVO (no 0): antes se exigía === 0 y por eso el gesto nunca arrancaba en el celular.
    function scrollArriba() {
      var y = Math.max(window.pageYOffset || 0, document.documentElement.scrollTop || 0, document.body.scrollTop || 0);
      return y <= 1;
    }
    function vistaActiva() {
      for (var i = 0; i < VISTAS.length; i++) {
        var sec = document.getElementById('vista-' + VISTAS[i]);
        if (sec && !sec.hidden) return VISTAS[i];
      }
      return null;
    }
    function mover(px, texto) {
      aviso.textContent = texto;
      aviso.style.transform = 'translate(-50%,' + (px - 60) + 'px)';
    }
    document.addEventListener('touchstart', function (ev) {
      var t = ev.target;
      var pantalla = document.getElementById('pantalla-app');
      var enModal = t.closest && t.closest('.modal, .modal-fondo, dialog, [role="dialog"], textarea, input, select');
      if (!pantalla || pantalla.hidden || enModal || !scrollArriba() || ev.touches.length !== 1) { y0 = null; return; }
      y0 = ev.touches[0].clientY; tirando = false; dist = 0;
    }, { passive: true });
    document.addEventListener('touchmove', function (ev) {
      if (y0 === null) return;
      dist = ev.touches[0].clientY - y0;
      if (dist > 10 && scrollArriba()) {
        tirando = true;
        mover(Math.min(dist / 2, 70), dist > UMBRAL ? 'Suelta para actualizar' : 'Sigue bajando…');
      } else if (dist <= 0) { tirando = false; mover(0, ''); aviso.style.transform = 'translate(-50%,-60px)'; }
    }, { passive: true });
    document.addEventListener('touchcancel', function () { y0 = null; tirando = false; aviso.style.transform = 'translate(-50%,-60px)'; }, { passive: true });
    document.addEventListener('touchend', function () {
      if (y0 === null) return;
      var listo = tirando && dist > UMBRAL;
      y0 = null; tirando = false;
      if (!listo) { aviso.style.transform = 'translate(-50%,-60px)'; return; }
      var v = vistaActiva();
      mover(60, 'Actualizando…');
      if (v && v !== 'simulador') mostrarVista(v);
      setTimeout(function () { aviso.style.transform = 'translate(-50%,-60px)'; }, 700);
    }, { passive: true });
  })();

  // ---------- Aviso de versión nueva ----------
  // Si el taller deja la pestaña abierta días, no ve las mejoras. Cada vez que vuelve a la pestaña
  // (y cada 10 min) se compara el app.js del servidor con el que está cargado; si cambió, sale una
  // barra "Hay una versión nueva — Actualizar". No recarga sola para no perder lo que se escribe.
  (function () {
    var base = null, avisado = false;
    function firma() {
      return fetch('/app.js', { cache: 'no-store' }).then(function (r) { return r.ok ? r.text() : null; })
        .then(function (t) { return t ? t.length + ':' + t.slice(-200) : null; }).catch(function () { return null; });
    }
    function mostrarBarra() {
      if (avisado) return; avisado = true;
      var bar = document.createElement('div');
      bar.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:10000;background:#1A1310;color:#fff;padding:12px 16px;border-radius:14px;box-shadow:0 8px 24px rgba(0,0,0,.3);display:flex;gap:12px;align-items:center;font-size:15px;max-width:92vw';
      bar.innerHTML = '<span>Hay una versión nueva del sistema.</span><button type="button" style="background:#D9642E;color:#fff;border:none;border-radius:10px;padding:8px 14px;font-weight:700;font-size:15px;cursor:pointer">Actualizar</button>';
      bar.querySelector('button').onclick = function () { location.reload(); };
      document.body.appendChild(bar);
    }
    function revisar() { firma().then(function (f) { if (!f) return; if (base === null) base = f; else if (f !== base) mostrarBarra(); }); }
    revisar();
    document.addEventListener('visibilitychange', function () { if (!document.hidden) revisar(); });
    setInterval(revisar, 10 * 60 * 1000);
  })();

  api('/auth/me').then(mostrarApp).catch(mostrarLogin);
})();
