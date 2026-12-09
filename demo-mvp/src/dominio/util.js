// Utilidades compartidas del dominio: fechas en America/La_Paz, normalización de texto,
// resultados {ok,data|error} y envío de avisos según el ruteo de la config.
const fs = require('node:fs');
const path = require('node:path');

const ZONA = 'America/La_Paz';
const RUTA_CONFIG = process.env.CONDOMINIO_CONFIG || path.join(__dirname, '..', '..', 'data', 'condominio.demo.json');

let configCache = null;
function getConfig() {
  if (!configCache) configCache = JSON.parse(fs.readFileSync(RUTA_CONFIG, 'utf8'));
  return configCache;
}

// ---------- resultados ----------
const ok = (data) => ({ ok: true, data });
const error = (mensaje) => ({ ok: false, error: mensaje });

// ---------- texto ----------
function normalizar(texto) {
  return String(texto ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim();
}

function normalizarTelefono(tel) {
  const t = String(tel ?? '').replace(/[\s\-()]/g, '');
  if (!t) return '';
  return t.startsWith('+') ? t : '+' + t;
}

// ---------- fechas (siempre en America/La_Paz) ----------
const fmtPartes = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function partesLaPaz(fecha = new Date()) {
  const p = {};
  for (const { type, value } of fmtPartes.formatToParts(fecha)) p[type] = value;
  return p;
}

// {fecha:'YYYY-MM-DD', hora:'HH:MM', dia_semana:'sábado'}
function ahora() {
  const p = partesLaPaz();
  const fecha = `${p.year}-${p.month}-${p.day}`;
  return { fecha, hora: `${p.hour}:${p.minute}`, dia_semana: nombreDia(fecha) };
}

function hoy() {
  return ahora().fecha;
}

// Marca de tiempo ISO con el desfase de La Paz, ej. 2026-12-03T10:15:00-04:00
function ahoraIso(fecha = new Date()) {
  const p = partesLaPaz(fecha);
  const local = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  const offMin = Math.round((local - Math.floor(fecha.getTime() / 1000) * 1000) / 60000);
  const signo = offMin >= 0 ? '+' : '-';
  const abs = Math.abs(offMin);
  const off = `${signo}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${off}`;
}

function fechaValida(fecha) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha))) return false;
  const [y, m, d] = fecha.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function horaValida(hora) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(hora));
}

// 'HH:MM' -> minutos desde medianoche
function aMin(hora) {
  const [h, m] = String(hora).split(':').map(Number);
  return h * 60 + m;
}

function deMin(min) {
  const m = ((min % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

// Minutos "absolutos" de una fecha+hora local (sirve para comparar con ahora())
function minutosAbs(fecha, hora = '00:00') {
  const [y, m, d] = fecha.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 60000 + aMin(hora);
}

function sumarDias(fecha, dias) {
  const [y, m, d] = fecha.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + dias));
  return dt.toISOString().slice(0, 10);
}

// 0 = domingo ... 6 = sábado
function diaSemana(fecha) {
  const [y, m, d] = fecha.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
function nombreDia(fecha) {
  return DIAS[diaSemana(fecha)];
}

// 'sáb 6/12'
function fechaCorta(fecha) {
  if (!fechaValida(fecha)) return String(fecha);
  const [, m, d] = fecha.split('-').map(Number);
  return `${nombreDia(fecha).slice(0, 3)} ${d}/${m}`;
}

// Rango 'HH:MM-HH:MM' -> [inicioMin, finMin]; si cruza la medianoche, fin += 1440
function rango(texto) {
  const [a, b] = String(texto).split('-').map((s) => s.trim());
  const ini = aMin(a);
  let fin = aMin(b);
  if (fin <= ini) fin += 1440;
  return [ini, fin];
}

// Horario tipo "Lun-Vie 08:30-12:30, 14:30-18:30", "Mar-Dom 09:00-20:00", "08:00-22:00" o "24h"
const ABREV = { dom: 0, lun: 1, mar: 2, mie: 3, jue: 4, vie: 5, sab: 6 };
function parsearHorario(texto) {
  const t = normalizar(texto);
  if (!t || t === '24h' || t === '24 h') return { siempre: true };
  const dias = new Set();
  const mDias = t.match(/^([a-z]{3})(?:\s*-\s*([a-z]{3}))?\s+/);
  let resto = t;
  if (mDias && mDias[1] in ABREV) {
    const a = ABREV[mDias[1]];
    const b = mDias[2] in ABREV ? ABREV[mDias[2]] : a;
    for (let i = a; ; i = (i + 1) % 7) { dias.add(i); if (i === b) break; }
    resto = t.slice(mDias[0].length);
  } else {
    for (let i = 0; i < 7; i++) dias.add(i);
  }
  const rangos = (resto.match(/\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}/g) || []).map((r) => rango(r.replace(/\s/g, '')));
  return { siempre: false, dias, rangos };
}

function dentroDeHorario(texto, fecha, hora) {
  const h = parsearHorario(texto);
  if (h.siempre) return true;
  if (!h.dias.has(diaSemana(fecha))) return false;
  const min = aMin(hora);
  return h.rangos.some(([a, b]) => min >= a && min < b);
}

// ---------- identidad y ruteo ----------
function buscarUnidadPorTelefono(telefono) {
  const tel = normalizarTelefono(telefono);
  for (const u of getConfig().unidades || []) {
    const r = (u.residentes || []).find((x) => normalizarTelefono(x.telefono) === tel);
    if (r) return { unidad: u, residente: r };
  }
  return null;
}

// Busca una unidad por texto libre ("Mz 1 - Casa 3", "mz1 casa 3", "casa 3")
function buscarUnidad(texto) {
  const unidades = getConfig().unidades || [];
  const compacto = (s) => normalizar(s).replace(/[^a-z0-9]/g, '');
  const q = compacto(texto);
  if (!q) return null;
  const exacta = unidades.find((u) => compacto(u.id) === q);
  if (exacta) return exacta;
  const parciales = unidades.filter((u) => compacto(u.id).endsWith(q) || compacto(u.id).includes(q));
  return parciales.length === 1 ? parciales[0] : null;
}

// Contacto (con su rol) que corresponde a un tema según config.ruteo
function destinoDe(tema) {
  const cfg = getConfig();
  let rol = (cfg.ruteo || {})[tema] || (cfg.ruteo || {}).otro || 'admin';
  let contacto = cfg.contactos[rol];
  if (!contacto || !contacto.telefono) { rol = 'admin'; contacto = cfg.contactos.admin; }
  return { rol, contacto };
}

// Carga perezosa para evitar dependencias circulares
function enviar(telefono, texto) {
  return require('../mensajeria').enviar(telefono, texto);
}

function avisarRol(rol, texto) {
  const c = getConfig().contactos[rol];
  if (c && c.telefono) enviar(c.telefono, texto);
  return c || null;
}

function avisarTema(tema, texto) {
  const { rol, contacto } = destinoDe(tema);
  enviar(contacto.telefono, texto);
  return { rol, contacto };
}

// Datos del que escribe; error si no es residente con unidad
function residenteDe(telefono) {
  const enc = buscarUnidadPorTelefono(telefono);
  if (!enc) return error('Este número no está registrado como residente del condominio.');
  return ok({ unidad: enc.unidad.id, nombre: enc.residente.nombre, telefono: normalizarTelefono(telefono), unidadCfg: enc.unidad });
}

function buscarPorId(coleccion, id) {
  const db = require('../store').leer();
  const idn = String(id ?? '').trim().toUpperCase();
  return { db, item: db[coleccion].find((x) => String(x.id).toUpperCase() === idn) };
}

function masNuevosPrimero(lista) {
  return [...lista].sort((a, b) => String(b.creado_en || '').localeCompare(String(a.creado_en || '')) || numId(b.id) - numId(a.id));
}
function numId(id) {
  const m = String(id).match(/(\d+)$/);
  return m ? Number(m[1]) : 0;
}

module.exports = {
  ZONA, getConfig, ok, error, normalizar, normalizarTelefono,
  ahora, hoy, ahoraIso, fechaValida, horaValida, aMin, deMin, minutosAbs, sumarDias,
  diaSemana, nombreDia, fechaCorta, rango, parsearHorario, dentroDeHorario,
  buscarUnidadPorTelefono, buscarUnidad, destinoDe, enviar, avisarRol, avisarTema,
  residenteDe, buscarPorId, masNuevosPrimero,
};
