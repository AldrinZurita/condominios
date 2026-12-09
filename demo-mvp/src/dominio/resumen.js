// v2: resumen operativo de un día para la administración y la caseta
const store = require('../store');
const u = require('./util');

// {fecha, reservas, visitas, tecnicos, paquetes_en_caseta, tickets_abiertos, derivaciones_abiertas}
// reservas/visitas/técnicos son de la fecha (por defecto hoy); paquetes, tickets y derivaciones
// son los pendientes al momento de consultar.
function resumenDia(fecha) {
  const f = fecha || u.hoy();
  if (!u.fechaValida(f)) return u.error('La fecha debe tener el formato AAAA-MM-DD.');
  const db = store.leer();
  const porHora = (campo) => (a, b) => String(a[campo] || '').localeCompare(String(b[campo] || ''));
  return u.ok({
    fecha: f,
    reservas: db.reservas.filter((r) => r.fecha === f && ['confirmada', 'pendiente'].includes(r.estado)).sort(porHora('inicio')),
    visitas: db.visitas.filter((v) => v.fecha === f && !['rechazada', 'no_llegó'].includes(v.estado)).sort(porHora('hora_aprox')),
    tecnicos: db.tecnicos.filter((t) => t.fecha === f && !['no_llegó', 'cancelado'].includes(t.estado)).sort(porHora('desde')),
    paquetes_en_caseta: db.paquetes.filter((p) => p.estado === 'en_caseta'),
    tickets_abiertos: db.tickets.filter((t) => t.estado !== 'resuelto'),
    derivaciones_abiertas: db.derivaciones.filter((d) => ['abierta', 'en_cola'].includes(d.estado)),
  });
}

module.exports = { resumenDia };
