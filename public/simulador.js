/* =========================================================
   Simulador de WhatsApp: cuatro teléfonos (Residente, Caseta, Admin, Externo)
   Externo = número no registrado (técnico, proveedor, repartidor): también lo atiende el bot.
   Habla con la API del contrato 4 (docs/arquitectura.md):
     GET  /api/config
     POST /api/mensajes {telefono, texto}
     GET  /api/mensajes?telefono=&desde=<id>   (polling cada 1 s)
     POST /api/reset
   ========================================================= */
'use strict';

const ZONA = 'America/La_Paz';
const POLL_MS = 1000;
const ESPERA_MAX_MS = 45000; // tope del indicador "escribiendo…"

// Mensajes rápidos para la demo
const RAPIDOS = {
  residente: [
    'Quiero reservar la churrasquera el sábado en la noche',
    'Viene mi primo Juan a las 4',
    'Va a llegar un delivery',
    '¿Puedo tener perro?',
    'Quiero hablar con el administrador',
  ],
  caseta: [
    'Reserva la churrasquera 2 el sábado en la noche para la casa 12 del manzano 3',
    'llegó paquete Mz 1 - Casa 3 caja de Amazon',
    'en caseta Pedro Rojas para Mz 3 - Casa 12',
    '¿Qué reservas hay hoy?',
  ],
  admin: [
    '¿Quién debe expensas?',
    '¿Qué hay para mañana?',
    'comunicado: Mañana sábado habrá corte de agua de 09:00 a 12:00 por mantenimiento del tanque.',
  ],
  externo: [
    'Hola, soy técnico de ELFEC, necesito ir a medir el consumo de los medidores esta semana, ¿qué horarios tienen?',
    'Traigo un pedido de PedidosYa para la casa 12 del manzano 3',
  ],
};

// Números externos de demo si /api/config no trae `externos`
const EXTERNOS_DEMO = [
  { nombre: 'Técnico ELFEC', telefono: '+59170000900' },
  { nombre: 'Repartidor PedidosYa', telefono: '+59170000901' },
];

const ICONOS = {
  residente: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  caseta: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5z"/><path d="M9 12l2 2 4-4"/></svg>',
  admin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M3 13h18"/></svg>',
  externo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 6h13v10H1z"/><path d="M14 9h4l3 3.5V16h-7"/><circle cx="5.5" cy="17.5" r="2"/><circle cx="17.5" cy="17.5" r="2"/></svg>',
};

const SVG_CHECK = '<svg class="check" viewBox="0 0 16 11"><path d="M1 6l3 3 6-7"/><path d="M6 8.5l1 1 6-8"/></svg>';
const SVG_RELOJ = '<svg class="reloj" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5"/><path d="M6 3.2V6l2 1.3"/></svg>';

/* ---------------- utilidades ---------------- */

// Escapa HTML para que el texto de un mensaje nunca se interprete como marcado
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Formato estilo WhatsApp: *negrita*, _cursiva_, ~tachado~, ```mono``` y saltos de línea.
// Primero se escapa el HTML y recién después se agregan etiquetas propias.
function formatoWhatsApp(texto) {
  let h = esc(texto).replace(/\r\n?/g, '\n');
  h = h.replace(/```([\s\S]+?)```/g, '<code>$1</code>');
  const marca = (sim, tag) => {
    const s = sim === '*' ? '\\*' : sim; // en modo /u solo se escapa lo necesario
    const re = new RegExp('(^|[^\\p{L}\\p{N}' + sim + '])' + s + '(?! )([^' + sim + '\\n]+?)(?<! )' + s + '(?![\\p{L}\\p{N}' + sim + '])', 'gu');
    h = h.replace(re, '$1<' + tag + '>$2</' + tag + '>');
  };
  marca('*', 'strong');
  marca('_', 'em');
  marca('~', 's');
  return h.replace(/\n/g, '<br>');
}

function horaDe(ts) {
  const d = ts ? new Date(ts) : new Date();
  if (isNaN(d)) return '';
  return d.toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: ZONA });
}

async function api(ruta, opciones = {}) {
  const r = await fetch(ruta, {
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    ...opciones,
  });
  if (r.status === 401) { location.href = '/login.html'; throw new Error('Sesión requerida'); }
  if (!r.ok && r.status !== 202) throw new Error('HTTP ' + r.status);
  const txt = await r.text();
  return txt ? JSON.parse(txt) : null;
}

let toastTimer;
function toast(texto, error = false) {
  const t = document.getElementById('toast');
  t.textContent = texto;
  t.classList.toggle('error', error);
  t.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('visible'), 2800);
}

// Indicador de conexión de la barra superior
const conexion = {
  fallos: 0,
  ok() {
    this.fallos = 0;
    const el = document.getElementById('estado-conexion');
    el.className = 'estado-conexion ok';
    el.querySelector('.txt').textContent = 'Servidor conectado';
    document.getElementById('banner').classList.remove('visible');
  },
  error() {
    this.fallos++;
    if (this.fallos < 3) return; // tolera fallos sueltos
    const el = document.getElementById('estado-conexion');
    el.className = 'estado-conexion error';
    el.querySelector('.txt').textContent = 'Sin conexión';
    document.getElementById('banner').classList.add('visible');
  },
};

/* ---------------- un teléfono ---------------- */

class Telefono {
  constructor({ rol, titulo, descripcion, nombreContacto, telefono }) {
    this.rol = rol;
    this.telefono = telefono;
    this.generacion = 0; // se incrementa al cambiar de número o reiniciar (descarta respuestas viejas)
    this.reiniciarEstado();

    const nodo = document.getElementById('tpl-telefono').content.firstElementChild.cloneNode(true);
    nodo.classList.add('rol-' + rol);
    nodo.querySelector('.rol-icono').innerHTML = ICONOS[rol];
    nodo.querySelector('.rol-titulo').textContent = titulo;
    this.elDesc = nodo.querySelector('.rol-desc');
    this.elDesc.textContent = descripcion;
    nodo.querySelector('.wa-nombre-txt').textContent = nombreContacto;
    this.el = nodo;
    this.elTelefono = nodo.querySelector('.telefono');
    this.elChat = nodo.querySelector('.chat');
    this.elMensajes = nodo.querySelector('.mensajes');
    this.elEscribiendo = nodo.querySelector('.escribiendo-slot');
    this.elEstado = nodo.querySelector('.wa-estado');
    this.elHora = nodo.querySelector('.status-hora');
    this.input = nodo.querySelector('input');
    this.btnEnviar = nodo.querySelector('.wa-enviar');

    nodo.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      this.enviar(this.input.value);
    });
    this.input.addEventListener('input', () => {
      this.btnEnviar.classList.toggle('con-texto', this.input.value.trim() !== '');
    });

    const lista = nodo.querySelector('.rapidos-lista');
    (RAPIDOS[rol] || []).forEach((txt) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'rapido';
      b.textContent = txt;
      b.addEventListener('click', () => this.enviar(txt));
      lista.appendChild(b);
    });
  }

  reiniciarEstado() {
    this.ultimoId = 0;
    this.vistos = new Set();
    this.pendientes = []; // mensajes optimistas aún no confirmados por el servidor
    this.esperando = false;
    this.esperaDesde = 0;
    this.ultimaDireccion = null;
    this.cargado = false;
    this.consultando = false;
  }

  cambiarTelefono(telefono, descripcion) {
    this.telefono = telefono;
    this.generacion++;
    if (descripcion != null) this.elDesc.textContent = descripcion;
    this.limpiar();
    this.poll();
  }

  limpiar() {
    this.reiniciarEstado();
    this.elMensajes.innerHTML = '';
    this.mostrarEscribiendo(false);
  }

  async enviar(texto) {
    texto = String(texto || '').trim();
    if (!texto || !this.telefono) return;
    this.input.value = '';
    this.btnEnviar.classList.remove('con-texto');
    this.input.focus({ preventScroll: true });

    // burbuja optimista con reloj (se reemplaza cuando llega desde el servidor)
    const nodo = this.crearBurbuja({ direccion: 'entrada', texto, ts: Date.now() }, true);
    this.pendientes.push({ texto, nodo });
    this.esperando = true;
    this.esperaDesde = Date.now();
    setTimeout(() => { if (this.esperando) this.mostrarEscribiendo(true); }, 450);

    try {
      await api('/api/mensajes', { method: 'POST', body: JSON.stringify({ telefono: this.telefono, texto }) });
      conexion.ok();
      setTimeout(() => this.poll(), 250);
    } catch (e) {
      this.esperando = false;
      this.mostrarEscribiendo(false);
      nodo.querySelector('.meta').innerHTML = '<span style="color:#d64545">no enviado</span>';
      toast('No se pudo enviar el mensaje', true);
    }
  }

  async poll() {
    if (!this.telefono || this.consultando) return;
    this.consultando = true;
    const gen = this.generacion;
    try {
      const url = '/api/mensajes?telefono=' + encodeURIComponent(this.telefono) + '&desde=' + encodeURIComponent(this.ultimoId);
      const lista = await api(url);
      if (gen !== this.generacion) return; // cambió el número mientras tanto
      conexion.ok();
      const nuevos = (Array.isArray(lista) ? lista : (lista && lista.data) || [])
        .filter((m) => m && !this.vistos.has(String(m.id)));
      const primeraCarga = !this.cargado;
      nuevos.forEach((m) => this.agregar(m, primeraCarga));
      this.cargado = true;
    } catch (e) {
      conexion.error();
    } finally {
      this.consultando = false;
      if (this.esperando && Date.now() - this.esperaDesde > ESPERA_MAX_MS) {
        this.esperando = false;
        this.mostrarEscribiendo(false);
      }
    }
  }

  agregar(m, primeraCarga) {
    this.vistos.add(String(m.id));
    if (m.id != null) this.ultimoId = m.id;

    if (m.direccion === 'entrada') {
      // ¿corresponde a un mensaje optimista? entonces lo confirmamos
      const i = this.pendientes.findIndex((p) => p.texto === String(m.texto).trim());
      if (i >= 0) {
        const p = this.pendientes.splice(i, 1)[0];
        p.nodo.querySelector('.meta').innerHTML = esc(horaDe(m.ts)) + SVG_CHECK;
        return;
      }
      this.crearBurbuja(m, false);
    } else {
      // respuesta del bot o aviso entrante
      this.crearBurbuja(m, false);
      this.marcarLeidos();
      if (this.esperando) {
        this.esperando = false;
        this.mostrarEscribiendo(false);
      } else if (!primeraCarga) {
        this.destellar(); // aviso que llegó sin que este teléfono preguntara
      }
    }
  }

  crearBurbuja(m, optimista) {
    const salida = m.direccion !== 'entrada'; // salida = bot → este teléfono (burbuja blanca)
    const div = document.createElement('div');
    div.className = 'msg ' + (salida ? 'in' : 'out');
    const dir = salida ? 'in' : 'out';
    if (this.ultimaDireccion !== dir) div.classList.add('primero');
    this.ultimaDireccion = dir;

    const meta = optimista ? esc(horaDe(m.ts)) + SVG_RELOJ
      : esc(horaDe(m.ts)) + (salida ? '' : SVG_CHECK);
    div.innerHTML = '<div class="burbuja"><span class="txt">' + formatoWhatsApp(m.texto) +
      '</span><span class="meta">' + meta + '</span></div>';

    this.elMensajes.appendChild(div);
    this.alFinal();
    return div;
  }

  // doble check azul en todo lo que ya respondió el bot
  marcarLeidos() {
    this.elMensajes.querySelectorAll('.msg.out:not(.leido)').forEach((n) => {
      if (n.querySelector('.check')) n.classList.add('leido');
    });
  }

  mostrarEscribiendo(si) {
    this.elEstado.textContent = si ? 'escribiendo…' : 'en línea';
    this.elEstado.classList.toggle('escribiendo', si);
    if (si) {
      if (!this.elEscribiendo.firstChild) {
        this.elEscribiendo.innerHTML = '<div class="msg in primero"><div class="burbuja escribiendo-burbuja"><span></span><span></span><span></span></div></div>';
        this.ultimaDireccion = null; // la siguiente burbuja vuelve a llevar colita
      }
      this.alFinal();
    } else {
      this.elEscribiendo.innerHTML = '';
    }
  }

  destellar() {
    this.elTelefono.classList.add('aviso');
    clearTimeout(this._destello);
    this._destello = setTimeout(() => this.elTelefono.classList.remove('aviso'), 1600);
  }

  alFinal() {
    requestAnimationFrame(() => { this.elChat.scrollTop = this.elChat.scrollHeight; });
  }

  actualizarReloj() {
    this.elHora.textContent = horaDe();
  }
}

/* ---------------- arranque ---------------- */

const telefonos = [];

function listaResidentes(config) {
  const res = [];
  // Solo los residentes marcados para el demo de chat (el resto existe para que el panel se vea real)
  const todas = config.unidades || [];
  const marcadas = todas.filter((u) => u.demo_chat);
  (marcadas.length ? marcadas : todas).forEach((u) => {
    const unidad = u.id || u.nombre || u.unidad || '';
    (u.residentes || []).forEach((r) => {
      if (r && r.telefono) res.push({ nombre: r.nombre, telefono: r.telefono, unidad, expensas: u.expensas || {} });
    });
  });
  return res;
}

function etiquetaExpensas(exp) {
  if (!exp || !exp.estado) return '';
  const mora = /mora/i.test(exp.estado) || Number(exp.saldo) > 0;
  return mora
    ? '<span class="etiqueta mora">En mora' + (exp.saldo ? ' · Bs ' + esc(exp.saldo) : '') + '</span>'
    : '<span class="etiqueta ok">Al día</span>';
}

// Reemplaza la cabecera del teléfono por título + etiqueta + <select>; devuelve {sel, extra}
function ponerSelector(tel, titulo, etiquetaAria, opciones) {
  const info = tel.el.querySelector('.rol-info');
  const fila = document.createElement('div');
  fila.className = 'rol-fila';
  fila.innerHTML = '<div class="rol-titulo"></div><span class="exp"></span>';
  fila.querySelector('.rol-titulo').textContent = titulo;
  const sel = document.createElement('select');
  sel.className = 'selector';
  sel.setAttribute('aria-label', etiquetaAria);
  opciones.forEach((txt, i) => {
    const o = document.createElement('option');
    o.value = String(i);
    o.textContent = txt;
    sel.appendChild(o);
  });
  info.innerHTML = '';
  info.appendChild(fila);
  info.appendChild(sel);
  tel.elDesc = document.createElement('div'); // no se usa en este teléfono
  return { sel, extra: fila.querySelector('.exp') };
}

function contacto(config, clave) {
  const c = (config.contactos || {})[clave] || {};
  return { nombre: c.nombre || '', telefono: c.telefono || '' };
}

async function iniciar() {
  let config;
  try {
    config = await api('/api/config');
    conexion.ok();
  } catch (e) {
    conexion.fallos = 3;
    conexion.error();
    setTimeout(iniciar, 3000);
    return;
  }
  if (config && config.data && !config.condominio) config = config.data;

  const cond = config.condominio || {};
  const nombreCond = cond.nombre || 'Condominio';
  document.getElementById('cond-nombre').textContent = nombreCond;
  document.getElementById('cond-sub').textContent =
    [cond.ciudad, 'Asistente de WhatsApp con IA'].filter(Boolean).join(' · ');
  document.title = nombreCond + ' · Simulador WhatsApp';
  const nombreBot = nombreCond.replace(/^condominio\s+/i, ''); // nombre corto del chat

  const residentes = listaResidentes(config);
  const caseta = contacto(config, 'caseta');
  const admin = contacto(config, 'admin');
  const r0 = residentes[0] || { nombre: 'Residente', telefono: '', unidad: '' };

  const tRes = new Telefono({
    rol: 'residente', titulo: 'Residente', descripcion: '',
    nombreContacto: nombreBot, telefono: r0.telefono,
  });
  const tGar = new Telefono({
    rol: 'caseta', titulo: 'Caseta · ' + (caseta.nombre || 'Guardia'),
    descripcion: 'Celular del puesto · ' + caseta.telefono,
    nombreContacto: nombreBot, telefono: caseta.telefono,
  });
  const tAdm = new Telefono({
    rol: 'admin', titulo: 'Administración',
    descripcion: (admin.nombre || 'Administrador') + ' · ' + admin.telefono,
    nombreContacto: nombreBot, telefono: admin.telefono,
  });

  // selector de residente en la cabecera del primer teléfono
  const selRes = ponerSelector(tRes, 'Residente', 'Elegir residente',
    residentes.map((r) => r.nombre + ' · ' + r.unidad));
  const pintarExp = () => {
    const r = residentes[Number(selRes.sel.value)] || r0;
    selRes.extra.innerHTML = etiquetaExpensas(r.expensas);
  };
  selRes.sel.addEventListener('change', () => {
    const r = residentes[Number(selRes.sel.value)];
    pintarExp();
    if (r) tRes.cambiarTelefono(r.telefono);
  });
  pintarExp();

  // cuarto teléfono: externo (número no registrado: técnico, proveedor, repartidor)
  const externos = (Array.isArray(config.externos) && config.externos.length ? config.externos : EXTERNOS_DEMO)
    .filter((x) => x && x.telefono);
  const e0 = externos[0] || EXTERNOS_DEMO[0];
  const tExt = new Telefono({
    rol: 'externo', titulo: 'Externo', descripcion: '',
    nombreContacto: nombreBot, telefono: e0.telefono,
  });
  const selExt = ponerSelector(tExt, 'Externo', 'Elegir número externo',
    externos.map((x) => (x.nombre || 'Externo') + ' · ' + x.telefono));
  selExt.extra.innerHTML = '<span class="etiqueta externo">No registrado</span>';
  selExt.sel.addEventListener('change', () => {
    const x = externos[Number(selExt.sel.value)];
    if (x) tExt.cambiarTelefono(x.telefono);
  });

  const esc_ = document.getElementById('escenario');
  [tRes, tGar, tAdm, tExt].forEach((t) => { esc_.appendChild(t.el); telefonos.push(t); t.actualizarReloj(); });

  // polling cada 1 s
  telefonos.forEach((t) => t.poll());
  setInterval(() => telefonos.forEach((t) => t.poll()), POLL_MS);
  setInterval(() => telefonos.forEach((t) => t.actualizarReloj()), 15000);

  document.getElementById('btn-reset').addEventListener('click', async (e) => {
    const b = e.currentTarget;
    if (!confirm('¿Reiniciar la demo? Se borran los mensajes y se vuelven a cargar los datos de ejemplo.')) return;
    b.disabled = true;
    try {
      await api('/api/reset', { method: 'POST' });
      telefonos.forEach((t) => { t.generacion++; t.limpiar(); t.poll(); });
      toast('Demo reiniciada');
    } catch (err) {
      toast('No se pudo reiniciar la demo', true);
    } finally {
      b.disabled = false;
    }
  });
}

document.addEventListener('DOMContentLoaded', iniciar);
