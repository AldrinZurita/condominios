// Utilidades puras (sin base de datos): texto, teléfonos, fechas en America/La_Paz y horarios.
// Todo Bolivia usa la misma zona horaria, así que va fija; si un día hay condominios en otra
// zona, esta constante pasa a ser un dato del condominio.

export const ZONA = 'America/La_Paz';

export type Resultado<T = any> = { ok: true; data: T } | { ok: false; error: string };

// ---------- resultados ----------
export const ok = <T = any>(data?: T): Resultado<T> => ({ ok: true, data } as Resultado<T>);
export const error = (mensaje: string): Resultado<any> => ({ ok: false, error: mensaje });

// ---------- texto ----------
export function normalizar(texto: any) {
  return String(texto ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim();
}

export function normalizarTelefono(tel) {
  const t = String(tel ?? '').replace(/[\s\-()]/g, '');
  if (!t) return '';
  return t.startsWith('+') ? t : '+' + t;
}

// ---------- fechas (siempre en America/La_Paz) ----------
const fmtPartes = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

export function partesLaPaz(fecha = new Date()) {
  const p: Record<string, string> = {};
  for (const { type, value } of fmtPartes.formatToParts(fecha)) p[type] = value;
  return p;
}

// {fecha:'YYYY-MM-DD', hora:'HH:MM', dia_semana:'sábado'}
export function ahora() {
  const p = partesLaPaz();
  const fecha = `${p.year}-${p.month}-${p.day}`;
  return { fecha, hora: `${p.hour}:${p.minute}`, dia_semana: nombreDia(fecha) };
}

export function hoy() {
  return ahora().fecha;
}

// Marca de tiempo ISO con el desfase de La Paz, ej. 2026-12-03T10:15:00-04:00
export function ahoraIso(fecha = new Date()) {
  const p = partesLaPaz(fecha);
  const local = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  const offMin = Math.round((local - Math.floor(fecha.getTime() / 1000) * 1000) / 60000);
  const signo = offMin >= 0 ? '+' : '-';
  const abs = Math.abs(offMin);
  const off = `${signo}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${off}`;
}

export function fechaValida(fecha) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha))) return false;
  const [y, m, d] = fecha.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function horaValida(hora) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(hora));
}

// 'HH:MM' -> minutos desde medianoche
export function aMin(hora) {
  const [h, m] = String(hora).split(':').map(Number);
  return h * 60 + m;
}

export function deMin(min) {
  const m = ((min % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

// Minutos "absolutos" de una fecha+hora local (sirve para comparar con ahora())
export function minutosAbs(fecha, hora = '00:00') {
  const [y, m, d] = fecha.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 60000 + aMin(hora);
}

export function sumarDias(fecha, dias) {
  const [y, m, d] = fecha.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + dias));
  return dt.toISOString().slice(0, 10);
}

// 0 = domingo ... 6 = sábado
export function diaSemana(fecha) {
  const [y, m, d] = fecha.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
export function nombreDia(fecha) {
  return DIAS[diaSemana(fecha)];
}

// 'sáb 6/12'
export function fechaCorta(fecha) {
  if (!fechaValida(fecha)) return String(fecha);
  const [, m, d] = fecha.split('-').map(Number);
  return `${nombreDia(fecha).slice(0, 3)} ${d}/${m}`;
}

// Rango 'HH:MM-HH:MM' -> [inicioMin, finMin]; si cruza la medianoche, fin += 1440
export function rango(texto) {
  const [a, b] = String(texto).split('-').map((s) => s.trim());
  const ini = aMin(a);
  let fin = aMin(b);
  if (fin <= ini) fin += 1440;
  return [ini, fin];
}

// Horario tipo "Lun-Vie 08:30-12:30, 14:30-18:30", "Mar-Dom 09:00-20:00", "08:00-22:00" o "24h"
const ABREV = { dom: 0, lun: 1, mar: 2, mie: 3, jue: 4, vie: 5, sab: 6 };
export function parsearHorario(texto) {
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

export function dentroDeHorario(texto, fecha, hora) {
  const h = parsearHorario(texto);
  if (h.siempre) return true;
  if (!h.dias.has(diaSemana(fecha))) return false;
  const min = aMin(hora);
  return h.rangos.some(([a, b]) => min >= a && min < b);
}


// Cuenta regresiva en minutos hasta una fecha+hora local (negativo si ya pasó)
export function minutosHasta(fecha: string, hora: string): number {
  const a = ahora();
  return minutosAbs(fecha, hora) - minutosAbs(a.fecha, a.hora);
}

export const ordenFecha = (a: any, b: any) =>
  String(b.creado_en || '').localeCompare(String(a.creado_en || '')) || numId(b.id) - numId(a.id);
function numId(id: any) {
  const m = String(id).match(/(\d+)$/);
  return m ? Number(m[1]) : 0;
}
export const masNuevosPrimero = (lista: any[]) => [...lista].sort(ordenFecha);
