/* =========================================================
   Panel del condominio (lo usa el administrador)
   API del contrato 4 (docs/arquitectura.md). Polling cada 3 s.
   ========================================================= */
'use strict';

const ZONA = 'America/La_Paz';
const POLL_MS = 3000;
const DIAS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

const estado = {
  config: null,
  lunes: null,          // 'YYYY-MM-DD' del lunes de la semana visible
  pestana: 'visitas',
  datos: {},            // listas por recurso
  firmas: {},           // JSON de la última lista pintada (para no repintar si no cambió)
  consultando: false,
};

/* ---------------- utilidades ---------------- */

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// *negrita* estilo WhatsApp y saltos de línea, después de escapar
function formato(texto) {
  return esc(texto)
    .replace(/(^|[^\p{L}\p{N}*])\*(?! )([^*\n]+?)(?<! )\*(?![\p{L}\p{N}*])/gu, '$1<strong>$2</strong>')
    .replace(/\r?\n/g, '<br>');
}

// primer campo con valor entre varios nombres posibles
function campo(obj, ...claves) {
  for (const k of claves) if (obj && obj[k] != null && obj[k] !== '') return obj[k];
  return '';
}

function normal(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

async function api(ruta, opciones = {}) {
  const r = await fetch(ruta, { headers: { 'Content-Type': 'application/json' }, cache: 'no-store', ...opciones });
  if (r.status === 401) { location.href = '/login.html'; throw new Error('Sesión requerida'); }
  const txt = await r.text();
  let json = null;
  try { json = txt ? JSON.parse(txt) : null; } catch (e) { /* respuesta no JSON */ }
  if (!r.ok) throw new Error((json && json.error) || 'HTTP ' + r.status);
  return json;
}

function lista(x) {
  if (Array.isArray(x)) return x;
  if (x && Array.isArray(x.data)) return x.data;
  return [];
}

let toastTimer;
function toast(texto, error = false) {
  const t = document.getElementById('toast');
  t.textContent = texto;
  t.classList.toggle('error', error);
  t.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('visible'), 3000);
}

function conexion(ok) {
  const el = document.getElementById('estado-conexion');
  el.className = 'estado-conexion ' + (ok ? 'ok' : 'error');
  el.querySelector('.txt').textContent = ok ? 'Servidor conectado' : 'Sin conexión';
  document.getElementById('banner').classList.toggle('visible', !ok);
}

/* ---------------- fechas (cadenas YYYY-MM-DD en hora de La Paz) ---------------- */

function hoyISO() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function aFecha(iso) { const [a, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(a, m - 1, d)); }
function aISO(f) { return f.toISOString().slice(0, 10); }
function sumarDias(iso, n) { const f = aFecha(iso); f.setUTCDate(f.getUTCDate() + n); return aISO(f); }
function lunesDe(iso) { const dow = (aFecha(iso).getUTCDay() + 6) % 7; return sumarDias(iso, -dow); }
function fechaCorta(iso) { const f = aFecha(iso); return f.getUTCDate() + ' ' + MESES[f.getUTCMonth()]; }

function fechaHora(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d)) return esc(ts);
  const dia = new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const hora = d.toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: ZONA });
  return (dia === hoyISO() ? 'Hoy' : fechaCorta(dia)) + ' ' + hora;
}
function fechaLegible(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return esc(iso || '');
  if (iso === hoyISO()) return 'Hoy';
  if (iso === sumarDias(hoyISO(), 1)) return 'Mañana';
  return DIAS[(aFecha(iso).getUTCDay() + 6) % 7] + ' ' + fechaCorta(iso);
}

/* ---------------- estados → colores ---------------- */

const PILLS = {
  confirmada: ['p-verde', 'Confirmada'], pendiente: ['p-ambar', 'Pendiente'],
  rechazada: ['p-rojo', 'Rechazada'], cancelada: ['p-gris', 'Cancelada'],
  esperada: ['p-azul', 'Esperada'], 'ingresó': ['p-verde', 'Ingresó'], ingreso: ['p-verde', 'Ingresó'],
  'no_llegó': ['p-gris', 'No llegó'], no_llego: ['p-gris', 'No llegó'],
  anunciado: ['p-azul', 'Anunciado'], en_caseta: ['p-ambar', 'En caseta'], entregado: ['p-verde', 'Entregado'],
  abierto: ['p-rojo', 'Abierto'], en_proceso: ['p-ambar', 'En proceso'], resuelto: ['p-verde', 'Resuelto'],
  listo: ['p-verde', 'Listo'], no_posible: ['p-gris', 'No posible'],
  pendiente_aut: ['p-ambar', 'Por autorizar'], autorizada: ['p-verde', 'Autorizada'],
  programado: ['p-azul', 'Programado'], ingresado: ['p-verde', 'Ingresó'],
  abierta: ['p-ambar', 'Abierta'], en_cola: ['p-azul', 'En cola (fuera de horario)'], esperado: ['p-azul', 'Esperado'],
  esperando_autorizacion: ['p-ambar', 'Esperando autorización'], autorizado: ['p-verde', 'Autorizado'],
  respondida: ['p-verde', 'Respondida'],
  atendida: ['p-verde', 'Atendida'], atendido: ['p-verde', 'Atendido'], enviado: ['p-verde', 'Enviado'],
};
function pill(valor) {
  if (!valor) return '<span class="pill p-gris">—</span>';
  const p = PILLS[valor] || PILLS[normal(valor).replace(/\s+/g, '_')] || ['p-gris', String(valor).replace(/_/g, ' ')];
  return '<span class="pill ' + p[0] + '">' + esc(p[1]) + '</span>';
}

/* ---------------- unidades ---------------- */

// número externo de demo (técnico, repartidor) → su nombre
function externoDe(tel) {
  const x = ((estado.config && estado.config.externos) || []).find((e) => e.telefono === tel);
  return x ? x.nombre : '';
}

function unidadDe(r) {
  const u = campo(r, 'unidad');
  if (u) return u;
  if (r && r.alcance === 'condominio') return 'Todo el condominio';
  if (r && (r.rol_origen === 'externo' || r.rol_origen === 'desconocido')) return 'Externo';
  const tel = campo(r, 'telefono');
  if (tel && estado.config) {
    for (const un of estado.config.unidades || []) {
      for (const res of un.residentes || []) if (res.telefono === tel) return un.id || un.nombre;
    }
  }
  return tel || '';
}
function residenteDe(r) {
  const n = campo(r, 'residente', 'nombre_residente');
  if (n) return n;
  const tel = campo(r, 'telefono');
  if (r && (r.rol_origen === 'externo' || r.rol_origen === 'desconocido')) return externoDe(tel) || tel;
  if (tel && estado.config) {
    for (const un of estado.config.unidades || []) {
      for (const res of un.residentes || []) if (res.telefono === tel) return res.nombre;
    }
  }
  return '';
}

/* ---------------- calendario semanal ---------------- */

function areasReservables() {
  const areas = (estado.config && estado.config.areas) || [];
  return areas.filter((a) => a.reservable !== false);
}

function infoArea(a) {
  const partes = [];
  if (a.modo === 'turnos' || a.duracion_turno) {
    const d = Number(a.duracion_turno) || 60; // minutos (valores chicos se toman como horas)
    partes.push('Turnos de ' + (d >= 10 ? (d % 60 ? d + ' min' : d / 60 + ' h') : d + ' h'));
  }
  else if (Array.isArray(a.bloques)) partes.push(a.bloques.map((b) => (typeof b === 'string' ? b : (b.inicio + '-' + b.fin))).join(' · '));
  if (a.max_invitados) partes.push('máx. ' + a.max_invitados + ' inv.');
  if (a.aprobacion === 'admin') partes.push('requiere aprobación');
  return partes.join(' · ');
}

function pintarCalendario() {
  const cal = document.getElementById('calendario');
  const hoy = hoyISO();
  const dias = Array.from({ length: 7 }, (_, i) => sumarDias(estado.lunes, i));
  document.getElementById('sem-rango').textContent = fechaCorta(dias[0]) + ' – ' + fechaCorta(dias[6]) + ' ' + aFecha(dias[6]).getUTCFullYear();

  const reservas = lista(estado.datos.reservasSemana)
    .filter((r) => r.estado === 'confirmada' || r.estado === 'pendiente');
  const areas = areasReservables();

  let h = '<div class="cal-celda cal-cab esquina">Área</div>';
  dias.forEach((d, i) => {
    h += '<div class="cal-celda cal-cab' + (d === hoy ? ' hoy' : '') + '">' + DIAS[i] +
      (d === hoy ? ' · hoy' : '') + '<span class="dia-num">' + aFecha(d).getUTCDate() + '</span></div>';
  });

  const usadas = new Set();
  areas.forEach((a) => {
    const claves = [normal(a.id), normal(a.nombre)].filter(Boolean);
    h += '<div class="cal-celda cal-area"><div class="cal-area-nombre">' + esc(a.nombre || a.id) +
      '</div><div class="cal-area-info">' + esc(infoArea(a)) + '</div></div>';
    dias.forEach((d) => {
      const delDia = reservas
        .filter((r) => r.fecha === d && claves.includes(normal(campo(r, 'area', 'area_id'))))
        .sort((x, y) => String(x.inicio).localeCompare(String(y.inicio)));
      delDia.forEach((r) => usadas.add(r.id));
      const clase = 'cal-celda cal-dia' + (d === hoy ? ' hoy' : '') + (d < hoy ? ' pasado' : '');
      h += '<div class="' + clase + '">' + (delDia.length ? delDia.map(tarjetaReserva).join('') : '') + '</div>';
    });
  });
  cal.innerHTML = h;

  // nota: áreas de uso libre + reservas que no calzan con ninguna fila
  const libres = ((estado.config && estado.config.areas) || []).filter((a) => a.reservable === false);
  const huerfanas = reservas.filter((r) => !usadas.has(r.id));
  let nota = libres.length
    ? 'Uso libre, sin reserva: ' + libres.map((a) => esc(a.nombre) + (a.horario ? ' (' + esc(a.horario) + ')' : '')).join(' · ')
    : '';
  if (huerfanas.length) nota += (nota ? '<br>' : '') + 'Otras reservas: ' + huerfanas.map((r) => esc(r.id + ' ' + campo(r, 'area') + ' ' + r.fecha)).join(', ');
  document.getElementById('cal-nota').innerHTML = nota;
  document.getElementById('cal-nota').style.display = nota ? '' : 'none';
}

function tarjetaReserva(r) {
  const pend = r.estado === 'pendiente';
  const inv = r.invitados ? '<div class="reserva-inv">' + esc(r.invitados) + ' invitados' + (residenteDe(r) ? ' · ' + esc(residenteDe(r).split(' ')[0]) : '') + '</div>' : '';
  return '<div class="reserva ' + esc(r.estado) + '" title="' + esc(r.id + ' · ' + (residenteDe(r) || '') + ' · ' + r.estado) + '">' +
    '<div class="reserva-hora"><span>' + esc(r.inicio || '') + (r.fin ? '–' + esc(r.fin) : '') + '</span><span class="reserva-id">' + esc(r.id) + '</span></div>' +
    '<div class="reserva-quien">' + esc(unidadDe(r)) + '</div>' + inv +
    (pend ? '<div class="reserva-quien" style="font-weight:700">Por aprobar</div>' +
      '<div class="reserva-acciones"><button class="btn btn-aprobar" data-aprobar="' + esc(r.id) + '">Aprobar</button>' +
      '<button class="btn btn-peligro" data-rechazar="' + esc(r.id) + '">Rechazar</button></div>' : '') +
    '</div>';
}

/* ---------------- pestañas y tablas ---------------- */

const tdId = (r) => '<td class="id">' + esc(r.id) + '</td>';
const tdUnidad = (r) => '<td class="nowrap">' + esc(unidadDe(r)) + (residenteDe(r) ? '<span class="sub">' + esc(residenteDe(r)) + '</span>' : '') + '</td>';
const tdCreado = (r) => '<td class="nowrap">' + fechaHora(campo(r, 'creado_en', 'ts')) + '</td>';

const PESTANAS = [
  {
    clave: 'visitas', titulo: 'Visitas', recurso: '/api/visitas',
    activos: (x) => ['esperada', 'pendiente', 'esperando_autorizacion'].includes(x.estado),
    cabeza: ['ID', 'Visitante', 'Unidad', 'Cuándo', 'Tipo', 'Estado'],
    fila: (r) => tdId(r) +
      '<td><strong>' + esc(campo(r, 'nombre_visita', 'nombre')) + '</strong>' +
      ([r.ci && 'CI ' + r.ci, r.placa && 'Placa ' + r.placa].filter(Boolean).length
        ? '<span class="sub">' + esc([r.ci && 'CI ' + r.ci, r.placa && 'Placa ' + r.placa].filter(Boolean).join(' · ')) + '</span>' : '') + '</td>' +
      tdUnidad(r) +
      '<td class="nowrap">' + fechaLegible(r.fecha) + ' ' + esc(campo(r, 'hora_aprox', 'hora')) + '</td>' +
      '<td>' + (r.tipo === 'no_anunciada' ? 'No anunciada' : (r.recurrente || r.tipo === 'recurrente' ? 'Recurrente' : 'Única')) + '</td>' +
      '<td>' + pill(r.estado) + '</td>',
  },
  {
    clave: 'paquetes', titulo: 'Paquetes', recurso: '/api/paquetes',
    activos: (x) => x.estado !== 'entregado',
    cabeza: ['ID', 'Unidad', 'Tipo', 'Descripción', 'Estado', 'Registrado'],
    fila: (r) => tdId(r) + tdUnidad(r) +
      '<td>' + (r.tipo === 'delivery' ? 'Delivery' : 'Paquete') + '</td>' +
      '<td class="largo">' + esc(campo(r, 'descripcion', 'empresa')) + '</td>' +
      '<td>' + pill(r.estado) + '</td>' + tdCreado(r),
  },
  {
    clave: 'tecnicos', titulo: 'Técnicos', recurso: '/api/tecnicos',
    activos: (x) => !['ingresó', 'finalizado', 'cancelado', 'no_llegó'].includes(x.estado),
    cabeza: ['ID', 'Unidad', 'Servicio', 'Motivo', 'Cuándo', 'Estado'],
    fila: (r) => tdId(r) + tdUnidad(r) +
      '<td><strong>' + esc(campo(r, 'servicio', 'empresa')) + '</strong>' +
        (r.contacto ? '<span class="sub">' + esc(r.contacto) + (r.origen === 'externo' ? ' · agendó el externo' : '') + '</span>' : '') + '</td>' +
      '<td class="largo">' + esc(r.motivo) + '</td>' +
      '<td class="nowrap">' + fechaLegible(r.fecha) + ' ' + esc(campo(r, 'franja') || [r.desde, r.hasta].filter(Boolean).join('–')) + '</td>' +
      '<td>' + pill(r.estado) + '</td>',
  },
  {
    clave: 'tickets', titulo: 'Reclamos', recurso: '/api/tickets',
    activos: (x) => x.estado !== 'resuelto',
    cabeza: ['ID', 'Unidad', 'Categoría', 'Descripción', 'Estado', 'Creado'],
    fila: (r) => tdId(r) + tdUnidad(r) +
      '<td style="text-transform:capitalize">' + esc(r.categoria) + '</td>' +
      '<td class="largo">' + esc(r.descripcion) + '</td>' +
      '<td>' + pill(r.estado) + '<div style="margin-top:6px"><select data-ticket="' + esc(r.id) + '" aria-label="Cambiar estado">' +
        ['abierto', 'en_proceso', 'resuelto'].map((e) => '<option value="' + e + '"' + (e === r.estado ? ' selected' : '') + '>' +
          { abierto: 'Abierto', en_proceso: 'En proceso', resuelto: 'Resuelto' }[e] + '</option>').join('') +
      '</select></div></td>' + tdCreado(r),
  },
  {
    clave: 'derivaciones', titulo: 'Derivaciones', recurso: '/api/derivaciones',
    activos: (x) => !['respondida', 'atendida', 'cerrada', 'resuelta', 'resuelto'].includes(x.estado),
    cabeza: ['ID', 'Quién', 'Tema', 'Resumen', 'Destino', 'Estado', 'Creado'],
    fila: (r) => {
      const c = r.contacto || {};
      const dest = campo(r, 'rol_destino', 'destino') || c.nombre;
      return tdId(r) + tdUnidad(r) +
        '<td><strong style="text-transform:capitalize">' + esc(campo(r, 'tema', 'motivo')) + '</strong>' +
        (r.urgente ? ' <span class="pill p-rojo">Urgente</span>' : '') +
        (r.fuera_de_horario ? '<span class="sub">Fuera de horario</span>' : '') + '</td>' +
        '<td class="largo">' + formato(campo(r, 'resumen', 'resumen_conversacion')) +
        (r.respuesta ? '<div class="respuesta-der"><strong>Respuesta:</strong> ' + formato(r.respuesta) + '</div>' : '') + '</td>' +
        '<td class="nowrap" style="text-transform:capitalize">' + esc(dest) + (c.nombre && c.nombre !== dest ? '<span class="sub">' + esc(c.nombre) + '</span>' : '') + '</td>' +
        '<td>' + pill(r.estado || 'pendiente') +
        (r.estado !== 'respondida' && r.telefono
          ? '<div style="margin-top:6px"><button class="btn btn-sm btn-primario" data-responder="' + esc(r.id) + '">Responder</button></div>' : '') +
        '</td>' + tdCreado(r);
    },
  },
  {
    clave: 'pedidos', titulo: 'Pedidos', recurso: '/api/pedidos',
    activos: (x) => !['listo', 'no_posible'].includes(x.estado),
    cabeza: ['ID', 'Unidad', 'Pedido al guardia', 'Estado', 'Creado'],
    fila: (r) => tdId(r) + tdUnidad(r) +
      '<td class="largo">' + esc(campo(r, 'texto', 'descripcion')) + '</td>' +
      '<td>' + pill(r.estado) + '</td>' + tdCreado(r),
  },
  { clave: 'comunicados', titulo: 'Comunicados', recurso: '/api/comunicados', activos: () => false },
];

const VACIOS = {
  visitas: 'No hay visitas registradas.', paquetes: 'No hay paquetes ni deliveries.',
  tecnicos: 'No hay técnicos programados.', tickets: 'No hay reclamos. ¡Todo en orden!',
  derivaciones: 'Nada derivado: el asistente resolvió todo.', pedidos: 'No hay pedidos al guardia.',
};
const SVG_VACIO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5h13L22 12v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6z"/></svg>';

function pintarPestanas() {
  const cont = document.getElementById('pestanas');
  cont.innerHTML = PESTANAS.map((p) => {
    const datos = lista(estado.datos[p.clave]);
    const n = p.clave === 'comunicados' ? datos.length : datos.filter(p.activos).length;
    const alerta = p.clave !== 'comunicados' && n > 0;
    return '<button class="pestana' + (p.clave === estado.pestana ? ' activa' : '') + '" role="tab" data-pestana="' + p.clave + '">' +
      esc(p.titulo) + '<span class="badge' + (alerta ? ' alerta' : '') + '">' + n + '</span></button>';
  }).join('');
}

function pintarContenido() {
  const p = PESTANAS.find((x) => x.clave === estado.pestana);
  const cont = document.getElementById('contenido');
  if (p.clave === 'comunicados') return pintarComunicados(cont);
  const datos = lista(estado.datos[p.clave]);
  if (!datos.length) {
    cont.innerHTML = '<div class="vacio">' + SVG_VACIO + esc(VACIOS[p.clave] || 'Sin registros.') + '</div>';
    return;
  }
  cont.innerHTML = '<div class="tabla-wrap"><table class="tabla"><thead><tr>' +
    p.cabeza.map((c) => '<th>' + esc(c) + '</th>').join('') + '</tr></thead><tbody>' +
    datos.map((r) => '<tr>' + p.fila(r) + '</tr>').join('') + '</tbody></table></div>';
}

function pintarComunicados(cont) {
  // el formulario se crea una sola vez para no perder lo que se está escribiendo
  if (!cont.querySelector('#form-comunicado')) {
    cont.innerHTML =
      '<form class="comunicado-form" id="form-comunicado">' +
      '<textarea id="txt-comunicado" placeholder="Escribe un comunicado para todos los residentes. Ej.: *Corte de agua* el sábado de 09:00 a 12:00 por mantenimiento del tanque." required></textarea>' +
      '<button class="btn btn-primario" type="submit"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M3.4 20.4 21 12 3.4 3.6 3.4 10.2 15 12 3.4 13.8z"/></svg>Enviar por WhatsApp</button>' +
      '</form><div class="comunicados-lista" id="lista-comunicados"></div>';
    cont.querySelector('#form-comunicado').addEventListener('submit', enviarComunicado);
  }
  const datos = lista(estado.datos.comunicados);
  const ic = '<div class="comunicado-icono"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11v2a1 1 0 0 0 1 1h3l5 4V6L7 10H4a1 1 0 0 0-1 1z"/><path d="M16 8.5a5 5 0 0 1 0 7"/><path d="M19 6a8.5 8.5 0 0 1 0 12"/></svg></div>';
  cont.querySelector('#lista-comunicados').innerHTML = datos.length
    ? datos.map((c) => {
      const env = campo(c, 'enviados', 'destinatarios');
      const nEnv = Array.isArray(env) ? env.length : env;
      return '<div class="comunicado">' + ic + '<div><div class="comunicado-texto">' + formato(c.texto) + '</div>' +
        '<div class="comunicado-meta">' + esc(c.id || '') + ' · ' + fechaHora(campo(c, 'creado_en', 'ts')) +
        (nEnv ? ' · enviado a ' + esc(nEnv) + ' residentes' : '') +
        (c.filtro ? ' · ' + esc(typeof c.filtro === 'string' ? c.filtro : JSON.stringify(c.filtro)) : '') + '</div></div></div>';
    }).join('')
    : '<div class="vacio" style="padding:30px">' + SVG_VACIO + 'Aún no se enviaron comunicados.</div>';
}

/* ---------------- contadores ---------------- */

function ponerContador(id, n) {
  const el = document.getElementById(id);
  const nuevo = String(n);
  if (el.textContent !== nuevo) {
    const habia = el.textContent !== '–';
    el.textContent = nuevo;
    if (habia) { el.classList.add('cambio'); setTimeout(() => el.classList.remove('cambio'), 1500); }
  }
}

function pintarContadores() {
  const activa = (r) => r.estado === 'confirmada' || r.estado === 'pendiente';
  ponerContador('c-reservas', lista(estado.datos.reservasHoy).filter((r) => activa(r) && r.fecha === hoyISO()).length);
  ponerContador('c-visitas', lista(estado.datos.visitas).filter((v) => v.estado === 'esperada').length);
  ponerContador('c-paquetes', lista(estado.datos.paquetes).filter((p) => p.estado === 'en_caseta').length);
  ponerContador('c-tickets', lista(estado.datos.tickets).filter((t) => t.estado !== 'resuelto').length);
}

/* ---------------- expensas (GET /api/estado-cuentas) ---------------- */

const bs = (n) => 'Bs ' + Number(n || 0).toLocaleString('es-BO');

async function cargarExpensas() {
  if (estado.sinExpensas) return;
  const tarjeta = document.getElementById('tarjeta-expensas');
  try {
    const r = await fetch('/api/estado-cuentas', { cache: 'no-store' });
    if (r.status === 404) { estado.sinExpensas = true; tarjeta.hidden = true; return; }
    if (!r.ok) return;
    let d = await r.json();
    if (d && d.data && !d.morosos) d = d.data;
    const firma = JSON.stringify(d);
    if (firma === estado.firmas.expensas) return;
    estado.firmas.expensas = firma;
    pintarExpensas(d || {});
    tarjeta.hidden = false;
  } catch (e) { /* se reintenta en el próximo ciclo */ }
}

function pintarExpensas(d) {
  const morosos = Array.isArray(d.morosos) ? d.morosos : [];
  const alDia = Number(d.al_dia) || 0;
  const total = alDia + morosos.length;
  const pct = total ? Math.round((alDia / total) * 100) : 0;
  const filas = morosos.length
    ? '<table class="tabla"><thead><tr><th>Unidad</th><th>Saldo</th><th>Meses</th></tr></thead><tbody>' +
      morosos.map((m) => '<tr><td class="nowrap"><strong>' + esc(m.unidad) + '</strong>' + (m.residente ? '<span class="sub">' + esc(m.residente) + '</span>' : '') + '</td>' +
        '<td class="nowrap"><span class="pill p-rojo">' + esc(bs(m.saldo)) + '</span></td><td>' + esc(m.meses || '—') + '</td></tr>').join('') +
      '</tbody></table>'
    : '<div class="vacio" style="padding:22px">' + SVG_VACIO + 'Todas las unidades están al día.</div>';
  document.getElementById('expensas').innerHTML =
    '<div class="exp-resumen">' +
      '<div class="exp-dato"><div class="exp-valor rojo">' + esc(bs(d.total_adeudado)) + '</div><div class="exp-label">Total adeudado</div></div>' +
      '<div class="exp-dato"><div class="exp-valor">' + morosos.length + '</div><div class="exp-label">Unidades en mora</div></div>' +
      '<div class="exp-dato"><div class="exp-valor verde">' + alDia + '<span class="exp-de"> / ' + total + '</span></div><div class="exp-label">Al día</div>' +
        '<div class="exp-barra" title="' + pct + '% al día"><i style="width:' + pct + '%"></i></div></div>' +
    '</div><div class="exp-morosos">' + filas + '</div>';
}

/* ---------------- carga de datos ---------------- */

async function cargar() {
  if (estado.consultando) return;
  estado.consultando = true;
  if (!estado.config || !estado.config.condominio) {
    if (await cargarConfig()) { delete estado.firmas.reservasSemana; iaIniciar(); }
  }
  const hoy = hoyISO();
  const pedidos = {
    reservasSemana: '/api/reservas?desde=' + estado.lunes + '&hasta=' + sumarDias(estado.lunes, 6),
    reservasHoy: '/api/reservas?desde=' + hoy + '&hasta=' + hoy,
  };
  PESTANAS.forEach((p) => { pedidos[p.clave] = p.recurso; });
  try {
    const claves = Object.keys(pedidos);
    const res = await Promise.allSettled(claves.map((k) => api(pedidos[k])));
    if (res.every((r) => r.status === 'rejected')) throw new Error('sin conexión');
    conexion(true);
    const cambios = new Set();
    res.forEach((r, i) => {
      if (r.status !== 'fulfilled') return;
      const k = claves[i];
      const firma = JSON.stringify(r.value);
      if (estado.firmas[k] !== firma) { estado.firmas[k] = firma; estado.datos[k] = r.value; cambios.add(k); }
    });
    if (cambios.has('reservasSemana')) pintarCalendario();
    if (cambios.size) { pintarContadores(); pintarPestanas(); }
    if (cambios.has(estado.pestana) && !document.activeElement.matches('select[data-ticket]')) pintarContenido();
    cargarExpensas();
    document.getElementById('actualizado').textContent = 'Actualizado ' +
      new Date().toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: ZONA });
  } catch (e) {
    conexion(false);
  } finally {
    estado.consultando = false;
  }
}

/* ---------------- acciones ---------------- */

async function accion(ruta, cuerpo, okTexto) {
  try {
    const r = await api(ruta, { method: 'POST', body: JSON.stringify(cuerpo || {}) });
    if (r && r.ok === false) throw new Error(r.error || 'No se pudo completar');
    toast(okTexto);
  } catch (e) {
    toast(e.message || 'Error', true);
  }
  estado.consultando = false;
  await cargar();
}

async function enviarComunicado(e) {
  e.preventDefault();
  const txt = document.getElementById('txt-comunicado');
  const texto = txt.value.trim();
  if (!texto) return;
  const btn = e.currentTarget.querySelector('button');
  btn.disabled = true;
  await accion('/api/comunicados', { texto }, 'Comunicado enviado a los residentes');
  txt.value = '';
  btn.disabled = false;
}

let rechazoId = null;
function pedirRechazo(id) {
  rechazoId = id;
  const dlg = document.getElementById('dlg-rechazo');
  document.getElementById('dlg-titulo').textContent = 'Rechazar reserva ' + id;
  document.getElementById('dlg-motivo').value = '';
  if (dlg.showModal) dlg.showModal();
  else {
    const m = prompt('Motivo del rechazo de ' + id + ':');
    if (m) accion('/api/reservas/' + encodeURIComponent(id) + '/rechazar', { motivo: m }, 'Reserva ' + id + ' rechazada');
  }
}

// Responder una derivación: la respuesta sale por el bot hacia quien escribió
let respuestaId = null;
function pedirRespuesta(id) {
  respuestaId = id;
  const der = lista(estado.datos.derivaciones).find((d) => d.id === id) || {};
  const quien = [unidadDe(der), residenteDe(der)].filter(Boolean).join(' · ');
  document.getElementById('dlg-resp-titulo').textContent = 'Responder ' + id + (quien ? ' · ' + quien : '');
  document.getElementById('dlg-resp-resumen').innerHTML = formato(campo(der, 'resumen', 'resumen_conversacion'));
  document.getElementById('dlg-resp-texto').value = '';
  const dlg = document.getElementById('dlg-responder');
  if (dlg.showModal) dlg.showModal();
  else {
    const t = prompt('Respuesta para ' + id + ':');
    if (t) accion('/api/derivaciones/' + encodeURIComponent(id) + '/responder', { texto: t }, 'Respuesta enviada (' + id + ')');
    respuestaId = null;
  }
}

function enlazarEventos() {
  document.getElementById('calendario').addEventListener('click', (e) => {
    const a = e.target.closest('[data-aprobar]');
    const r = e.target.closest('[data-rechazar]');
    if (a) {
      a.disabled = true;
      const id = a.dataset.aprobar;
      accion('/api/reservas/' + encodeURIComponent(id) + '/aprobar', {}, 'Reserva ' + id + ' aprobada · se avisó al residente');
    } else if (r) {
      pedirRechazo(r.dataset.rechazar);
    }
  });

  document.getElementById('dlg-rechazo').addEventListener('close', (e) => {
    const dlg = e.currentTarget;
    const motivo = document.getElementById('dlg-motivo').value.trim();
    if (dlg.returnValue === 'ok' && rechazoId && motivo) {
      accion('/api/reservas/' + encodeURIComponent(rechazoId) + '/rechazar', { motivo }, 'Reserva ' + rechazoId + ' rechazada · se avisó al residente');
    }
    rechazoId = null;
  });

  document.getElementById('pestanas').addEventListener('click', (e) => {
    const b = e.target.closest('[data-pestana]');
    if (!b) return;
    estado.pestana = b.dataset.pestana;
    try { localStorage.setItem('panel.pestana', estado.pestana); } catch (_) { /* sin almacenamiento */ }
    document.getElementById('contenido').innerHTML = '';
    pintarPestanas();
    pintarContenido();
  });

  document.getElementById('contenido').addEventListener('click', (e) => {
    const b = e.target.closest('[data-responder]');
    if (b) pedirRespuesta(b.dataset.responder);
  });

  document.getElementById('dlg-responder').addEventListener('close', (e) => {
    const dlg = e.currentTarget;
    const texto = document.getElementById('dlg-resp-texto').value.trim();
    if (dlg.returnValue === 'ok' && respuestaId && texto) {
      accion('/api/derivaciones/' + encodeURIComponent(respuestaId) + '/responder', { texto },
        'Respuesta enviada (' + respuestaId + ') · le llegó por WhatsApp');
    }
    respuestaId = null;
  });

  document.getElementById('contenido').addEventListener('change', (e) => {
    const s = e.target.closest('select[data-ticket]');
    if (!s) return;
    const id = s.dataset.ticket;
    s.blur();
    accion('/api/tickets/' + encodeURIComponent(id) + '/estado', { estado: s.value }, 'Reclamo ' + id + ' actualizado · se avisó al residente');
  });

  const mover = (dias) => {
    estado.lunes = dias == null ? lunesDe(hoyISO()) : sumarDias(estado.lunes, dias);
    delete estado.firmas.reservasSemana;
    estado.datos.reservasSemana = [];
    pintarCalendario();
    estado.consultando = false;
    cargar();
  };
  document.getElementById('sem-ant').addEventListener('click', () => mover(-7));
  document.getElementById('sem-sig').addEventListener('click', () => mover(7));
  document.getElementById('sem-hoy').addEventListener('click', () => mover(null));

  document.getElementById('btn-reset').addEventListener('click', async (e) => {
    if (!confirm('¿Reiniciar la demo? Se borran los mensajes y se vuelven a cargar los datos de ejemplo.')) return;
    const b = e.currentTarget;
    b.disabled = true;
    estado.firmas = {};
    await accion('/api/reset', {}, 'Demo reiniciada');
    ia.ultimoId = 0; ia.vistos.clear(); iaLimpiar();
    b.disabled = false;
  });
}

async function iniciar() {
  estado.lunes = lunesDe(hoyISO());
  try { estado.pestana = localStorage.getItem('panel.pestana') || estado.pestana; } catch (_) { /* sin almacenamiento */ }
  if (!PESTANAS.some((p) => p.clave === estado.pestana)) estado.pestana = 'visitas';

  const f = aFecha(hoyISO());
  const largo = new Intl.DateTimeFormat('es-BO', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(f);
  document.getElementById('hoy-texto').textContent = largo.charAt(0).toUpperCase() + largo.slice(1) +
    ' · Todo lo que pasa por el asistente queda registrado aquí.';

  enlazarEventos();
  await cargarConfig();
  iaIniciar();
  pintarCalendario();
  pintarPestanas();
  pintarContenido();
  await cargar();
  setInterval(cargar, POLL_MS);
}

// config del condominio (áreas, unidades); se reintenta en cada ciclo si falló
async function cargarConfig() {
  try {
    let c = await api('/api/config');
    if (c && c.data && !c.condominio) c = c.data;
    estado.config = c || {};
    const cond = estado.config.condominio || {};
    document.getElementById('cond-nombre').textContent = cond.nombre || 'Condominio';
    document.getElementById('cond-sub').textContent = [cond.ciudad, 'Panel del condominio'].filter(Boolean).join(' · ');
    document.title = (cond.nombre || 'Condominio') + ' · Panel';
    return true;
  } catch (e) {
    conexion(false);
    estado.config = {};
    return false;
  }
}


/* ---------------- Asistente IA del panel ----------------
   Es el MISMO bot que atiende por WhatsApp: el panel habla con la administración
   usando el mismo endpoint (POST /api/mensajes) y lee las respuestas con GET /api/mensajes. */
const ia = {
  telefono: '', ultimoId: 0, consultando: false, esperando: false, esperaDesde: 0,
  vistos: new Set(), iniciado: false,
};
const IA_ESPERA_MAX_MS = 45000;
const IA_RAPIDOS = ['¿Quién debe expensas?', '¿Qué hay para mañana?', '¿Qué reservas hay hoy?', '¿Qué reclamos están abiertos?'];

function iaIniciar() {
  const admin = (estado.config && estado.config.contactos && estado.config.contactos.admin) || {};
  ia.telefono = admin.telefono || '';
  const nota = document.getElementById('ia-nota');
  if (!ia.telefono) { nota.textContent = 'No hay un celular de administración configurado.'; return; }
  nota.textContent = 'El mismo asistente que responde por WhatsApp · hablas como ' + (admin.nombre || 'la administración');
  if (ia.iniciado) return;
  ia.iniciado = true;

  document.getElementById('ia-rapidos').innerHTML = IA_RAPIDOS.map((t) => '<button type="button" data-ia-rapido="' + esc(t) + '">' + esc(t) + '</button>').join('');
  document.getElementById('ia-rapidos').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ia-rapido]');
    if (b) iaEnviar(b.dataset.iaRapido);
  });
  document.getElementById('ia-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = document.getElementById('ia-texto');
    const t = inp.value.trim();
    if (t) { inp.value = ''; iaEnviar(t); }
  });
  document.getElementById('ia-limpiar').addEventListener('click', iaLimpiar);
  iaConsultar();
  setInterval(iaConsultar, 1500);
}

function iaLimpiar() {
  document.querySelectorAll('#ia-chat .msg, #ia-chat .ia-escribiendo').forEach((n) => n.remove());
  document.getElementById('ia-vacio').hidden = false;
  ia.esperando = false;
}

function iaHora(ts) {
  const d = ts ? new Date(ts) : new Date();
  return isNaN(d) ? '' : d.toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: ZONA });
}

function iaPintar(m) {
  if (ia.vistos.has(m.id)) return;
  ia.vistos.add(m.id);
  const chat = document.getElementById('ia-chat');
  document.getElementById('ia-vacio').hidden = true;
  const propio = m.direccion === 'entrada'; // lo que escribió el administrador
  const div = document.createElement('div');
  div.className = 'msg ' + (propio ? 'out' : 'in');
  div.innerHTML = '<div class="burbuja">' + (propio ? '' : '<span class="etiqueta-bot">Asistente</span>') +
    formato(m.texto) + '<span class="meta"> ' + esc(iaHora(m.ts)) + '</span></div>';
  const esc_ = chat.querySelector('.ia-escribiendo');
  chat.insertBefore(div, esc_ || null);
  if (!propio) iaEsperando(false);
  chat.scrollTop = chat.scrollHeight;
}

function iaEsperando(si) {
  const chat = document.getElementById('ia-chat');
  const actual = chat.querySelector('.ia-escribiendo');
  ia.esperando = si;
  if (si) ia.esperaDesde = Date.now();
  if (si && !actual) {
    const d = document.createElement('div');
    d.className = 'msg in ia-escribiendo';
    d.innerHTML = '<div class="burbuja escribiendo-burbuja"><span></span><span></span><span></span></div>';
    chat.appendChild(d);
    chat.scrollTop = chat.scrollHeight;
  } else if (!si && actual) {
    actual.remove();
  }
}

async function iaConsultar() {
  if (!ia.telefono || ia.consultando) return;
  ia.consultando = true;
  try {
    const r = await api('/api/mensajes?telefono=' + encodeURIComponent(ia.telefono) + '&desde=' + ia.ultimoId);
    const msgs = lista(r);
    if (msgs.length === 0 && ia.ultimoId > 0 && ia.vistos.size > 0) {
      // si el servidor se reinició o vació los mensajes, id máximo vuelve a ser menor: reenganchar
      const todos = lista(await api('/api/mensajes?telefono=' + encodeURIComponent(ia.telefono) + '&desde=0'));
      const max = todos.reduce((a, m) => Math.max(a, m.id), 0);
      if (max < ia.ultimoId) { ia.ultimoId = 0; ia.vistos.clear(); iaLimpiar(); }
    }
    for (const m of msgs) { iaPintar(m); ia.ultimoId = Math.max(ia.ultimoId, m.id); }
    if (ia.esperando && Date.now() - ia.esperaDesde > IA_ESPERA_MAX_MS) iaEsperando(false);
  } catch (e) { /* el indicador de conexión del panel ya avisa */ }
  ia.consultando = false;
}

async function iaEnviar(texto) {
  if (!ia.telefono) return;
  document.getElementById('ia-enviar').disabled = true;
  try {
    await api('/api/mensajes', { method: 'POST', body: JSON.stringify({ telefono: ia.telefono, texto }) });
    iaEsperando(true);
    iaConsultar();
  } catch (e) {
    toast('No se pudo enviar el mensaje: ' + e.message, true);
  }
  document.getElementById('ia-enviar').disabled = false;
}

document.addEventListener('DOMContentLoaded', iniciar);
