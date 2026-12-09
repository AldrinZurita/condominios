// Reservas de áreas comunes
const store = require('../store');
const u = require('./util');

const ACTIVAS = ['confirmada', 'pendiente'];

// Busca un área por nombre aproximado ("churrasquera 1", "salon", "cancha")
function buscarArea(nombre) {
  const areas = u.getConfig().areas || [];
  const q = u.normalizar(nombre);
  if (!q) return u.error('Indica el área común.');
  const exacta = areas.find((a) => u.normalizar(a.nombre) === q);
  if (exacta) return u.ok(exacta);
  const parciales = areas.filter((a) => {
    const n = u.normalizar(a.nombre);
    return n.includes(q) || q.includes(n) || n.split(' ')[0] === q.split(' ')[0];
  });
  if (parciales.length === 1) return u.ok(parciales[0]);
  if (parciales.length > 1) return u.error(`Hay varias áreas que coinciden: ${parciales.map((a) => a.nombre).join(', ')}. ¿Cuál quieres?`);
  const reservables = areas.filter((a) => a.reservable).map((a) => a.nombre).join(', ');
  return u.error(`No existe el área "${nombre}". Las áreas reservables son: ${reservables}.`);
}

// Bloques posibles de un área para una fecha: [{inicio, fin}]
function bloquesDe(area) {
  if (area.modo === 'turnos') {
    const h = u.parsearHorario(area.horario || '00:00-24:00');
    const dur = Number(area.duracion_turno) || 60;
    const res = [];
    for (const [a, b] of h.rangos || []) for (let m = a; m + dur <= b; m += dur) res.push({ inicio: u.deMin(m), fin: u.deMin(m + dur) });
    return res;
  }
  return (area.bloques || []).map((b) => { const [i, f] = b.split('-'); return { inicio: i.trim(), fin: f.trim() }; });
}

function rangoDe(inicio, fin) {
  return u.rango(`${inicio}-${fin}`);
}

function seSolapan(a, b) {
  return a[0] < b[1] && b[0] < a[1];
}

function reservasActivas(db, area, fecha) {
  return db.reservas.filter((r) => r.area === area && r.fecha === fecha && ACTIVAS.includes(r.estado));
}

function abreEseDia(area, fecha) {
  const h = u.parsearHorario(area.horario || '');
  return h.siempre || !h.dias || h.dias.has(u.diaSemana(fecha));
}

// {area, fecha, bloques:[{inicio, fin, libre}]}
function disponibilidad({ area, fecha } = {}) {
  const ra = buscarArea(area);
  if (!ra.ok) return ra;
  const a = ra.data;
  if (!a.reservable) return u.error(`${a.nombre} no se reserva${a.horario ? `: es de uso libre, horario ${a.horario}` : ''}.`);
  if (!u.fechaValida(fecha)) return u.error('La fecha debe tener el formato AAAA-MM-DD.');
  if (!abreEseDia(a, fecha)) return u.error(`${a.nombre} no abre ese día (horario ${a.horario}).`);
  const ocupadas = reservasActivas(store.leer(), a.nombre, fecha).map((r) => rangoDe(r.inicio, r.fin));
  const bloques = bloquesDe(a).map((b) => ({ ...b, libre: !ocupadas.some((o) => seSolapan(o, rangoDe(b.inicio, b.fin))) }));
  return u.ok({ area: a.nombre, fecha, bloques });
}

// Valida inicio/fin contra los bloques o turnos del área; devuelve {inicio, fin}
function validarHorario(area, inicio, fin) {
  if (!u.horaValida(inicio)) return u.error('La hora de inicio debe tener el formato HH:MM.');
  if (fin && !u.horaValida(fin)) return u.error('La hora de fin debe tener el formato HH:MM.');
  const bloques = bloquesDe(area);
  if (area.modo === 'turnos') {
    const dur = Number(area.duracion_turno) || 60;
    const finReal = fin || u.deMin(u.aMin(inicio) + dur);
    const [a, b] = rangoDe(inicio, finReal);
    const h = u.parsearHorario(area.horario || '00:00-24:00');
    const dentro = (h.rangos || []).some(([x, y]) => a >= x && b <= y && (a - x) % dur === 0 && (b - a) % dur === 0);
    if (!dentro) return u.error(`Horario no válido para ${area.nombre}: turnos de ${dur} min entre ${area.horario}.`);
    return u.ok({ inicio, fin: finReal });
  }
  const b = bloques.find((x) => x.inicio === inicio && (!fin || x.fin === fin));
  if (!b) return u.error(`Horario no válido para ${area.nombre}. Bloques disponibles: ${bloques.map((x) => `${x.inicio}–${x.fin}`).join(' o ')}.`);
  return u.ok(b);
}

const PERSONAL = ['caseta', 'admin', 'directiva'];
const NOMBRE_ROL = { caseta: 'Caseta', admin: 'Administración', directiva: 'La directiva' };

// Residente titular de una unidad: el propietario o, si no hay, el primero
function titularDe(uc) {
  const rs = uc.residentes || [];
  return rs.find((r) => r.rol === 'propietario') || rs[0] || null;
}

// Quién reserva y a nombre de qué unidad.
// Residente: su unidad (si es multiunidad puede elegir una de las suyas).
// Caseta/admin/directiva: `unidad` es obligatoria y la reserva queda a nombre del titular.
function solicitanteReserva(telefono, unidad) {
  const ident = require('./config').identificar(telefono);
  if (PERSONAL.includes(ident.rol)) {
    if (!unidad || !String(unidad).trim()) return u.error('Indica a nombre de qué unidad es la reserva (ej. "Mz 3 - Casa 12").');
    const uc = u.buscarUnidad(unidad);
    if (!uc) return u.error(`No encontré la unidad "${unidad}".`);
    const tit = titularDe(uc);
    return u.ok({
      unidad: uc.id, nombre: tit ? tit.nombre : null, telefono: tit ? u.normalizarTelefono(tit.telefono) : null, unidadCfg: uc,
      por: { rol: ident.rol, nombre: ident.nombre, telefono: u.normalizarTelefono(telefono) },
    });
  }
  const quien = u.residenteDe(telefono);
  if (!quien.ok) return quien;
  if (unidad && ident.unidades && ident.unidades.length > 1) {
    const uc = u.buscarUnidad(unidad);
    if (uc && ident.unidades.includes(uc.id)) return u.ok({ ...quien.data, unidad: uc.id, unidadCfg: uc, por: null });
  }
  return u.ok({ ...quien.data, por: null });
}

// Valida reglas → {id:'R-n', estado:'confirmada'|'pendiente', ...}
// v2: caseta/admin/directiva pasan `unidad` y se avisa al residente titular.
function crearReserva({ telefono, unidad: unidadPedida, area, fecha, inicio, fin, invitados } = {}) {
  const quien = solicitanteReserva(telefono, unidadPedida);
  if (!quien.ok) return quien;
  const { unidad, nombre, unidadCfg, por } = quien.data;
  const telTitular = quien.data.telefono;
  const cfg = u.getConfig();

  const ra = buscarArea(area);
  if (!ra.ok) return ra;
  const a = ra.data;
  if (!a.reservable) return u.error(`${a.nombre} no se reserva${a.horario ? `: es de uso libre, horario ${a.horario}` : ''}.`);
  if (!u.fechaValida(fecha)) return u.error('La fecha debe tener el formato AAAA-MM-DD.');
  if (!abreEseDia(a, fecha)) return u.error(`${a.nombre} no abre ese día (horario ${a.horario}).`);

  const rh = validarHorario(a, inicio, fin);
  if (!rh.ok) return rh;
  const { inicio: ini, fin: fn } = rh.data;

  const nInv = invitados === undefined || invitados === null || invitados === '' ? 0 : Number(invitados);
  if (!Number.isInteger(nInv) || nInv < 0) return u.error('La cantidad de invitados debe ser un número entero.');
  if (a.max_invitados != null && nInv > a.max_invitados) return u.error(`${a.nombre} admite máximo ${a.max_invitados} invitados.`);

  // Anticipación
  const ahora = u.ahora();
  const faltanMin = u.minutosAbs(fecha, ini) - u.minutosAbs(ahora.fecha, ahora.hora);
  if (faltanMin <= 0) return u.error('Esa fecha y hora ya pasaron.');
  const minHoras = Number(a.anticipacion_min_horas) || 0;
  if (faltanMin < minHoras * 60) return u.error(`${a.nombre} se reserva con al menos ${minHoras} horas de anticipación.`);
  if (a.anticipacion_max_dias && faltanMin > a.anticipacion_max_dias * 1440) return u.error(`${a.nombre} se reserva con máximo ${a.anticipacion_max_dias} días de anticipación.`);

  // Bloqueo por mora
  if (cfg.politicas && cfg.politicas.bloqueo_por_mora && unidadCfg.expensas && unidadCfg.expensas.estado === 'en_mora') {
    return u.error(`No se puede reservar: la unidad ${unidad} tiene expensas pendientes (Bs ${unidadCfg.expensas.saldo}). Regulariza con la administración para habilitar reservas.`);
  }

  const db = store.leer();
  // Límite mensual por unidad (por área)
  if (a.max_reservas_por_unidad_mes) {
    const mes = fecha.slice(0, 7);
    const n = db.reservas.filter((r) => r.unidad === unidad && r.area === a.nombre && r.fecha.slice(0, 7) === mes && ACTIVAS.includes(r.estado)).length;
    if (n >= a.max_reservas_por_unidad_mes) return u.error(`${por ? `La unidad ${unidad}` : 'Tu unidad'} ya tiene ${n} reserva(s) de ${a.nombre} este mes (máximo ${a.max_reservas_por_unidad_mes}).`);
  }

  // Solape
  const nuevo = rangoDe(ini, fn);
  const choque = reservasActivas(db, a.nombre, fecha).find((r) => seSolapan(nuevo, rangoDe(r.inicio, r.fin)));
  if (choque) return u.error(`${a.nombre} ya está ocupada el ${u.fechaCorta(fecha)} de ${choque.inicio} a ${choque.fin}.`);

  const id = store.siguienteId('R');
  const estado = a.aprobacion === 'admin' ? 'pendiente' : 'confirmada';
  const reserva = {
    id, unidad, residente: nombre, telefono: telTitular, area: a.nombre, fecha, inicio: ini, fin: fn,
    invitados: nInv, estado, costo: a.costo || 0, garantia: a.garantia || 0, creado_en: u.ahoraIso(),
  };
  if (por) reserva.creada_por = por;
  db.reservas.push(reserva);
  store.guardar(db);

  const resumen = `${a.nombre} · ${u.fechaCorta(fecha)} · ${ini}–${fn} · ${nInv} invitados · ${unidad} (${nombre})`;
  if (estado === 'confirmada') {
    u.avisarTema('reservas', `📅 Reserva ${id} confirmada · ${resumen}. Dejar pasar a sus invitados.`);
  } else {
    const costo = a.costo ? ` · Bs ${a.costo}${a.garantia ? ` + garantía Bs ${a.garantia}` : ''}` : '';
    u.avisarTema('reservas_aprobacion', `📝 Reserva ${id} pendiente de aprobación · ${resumen}${costo}. Responde "aprobar ${id}" o "rechazar ${id} motivo".`);
  }
  // Reserva hecha por el personal: se avisa al residente titular
  if (por && telTitular) {
    const pago = a.costo ? ` Costo Bs ${a.costo}${a.garantia ? ` + garantía Bs ${a.garantia}` : ''}.` : '';
    u.enviar(telTitular, `📅 ${NOMBRE_ROL[por.rol]} reservó a tu nombre ${a.nombre} · ${u.fechaCorta(fecha)} · ${ini}–${fn} · ${nInv} invitados (${id}, ${estado}).${pago} Si no la pediste, avísame y la cancelo.`);
  }
  return u.ok({ ...reserva, reglas: a.reglas || null });
}

// Residente: solo las de su unidad. v2: admin/directiva pueden cancelar cualquiera (se avisa al residente).
function cancelarReserva({ telefono, id } = {}) {
  const ident = require('./config').identificar(telefono);
  const esAdmin = ident.rol === 'admin' || ident.rol === 'directiva';
  let quien = null;
  if (!esAdmin) {
    quien = u.residenteDe(telefono);
    if (!quien.ok) return quien;
  }
  const { db, item } = u.buscarPorId('reservas', id);
  if (!item || (!esAdmin && item.unidad !== quien.data.unidad)) return u.error(esAdmin ? `No existe la reserva ${id}.` : `No encontré la reserva ${id} en tu unidad.`);
  if (!ACTIVAS.includes(item.estado)) return u.error(`La reserva ${item.id} ya está ${item.estado}.`);
  const estabaConfirmada = item.estado === 'confirmada';
  item.estado = 'cancelada';
  item.cancelada_en = u.ahoraIso();
  store.guardar(db);
  const txt = `❌ Reserva ${item.id} cancelada · ${item.area} · ${u.fechaCorta(item.fecha)} · ${item.inicio}–${item.fin} · ${item.unidad}.`;
  u.avisarTema(estabaConfirmada ? 'reservas' : 'reservas_aprobacion', txt);
  if (esAdmin) {
    item.cancelada_por = { rol: ident.rol, nombre: ident.nombre };
    store.guardar(db);
    if (item.telefono) u.enviar(item.telefono, `${txt.replace('❌ Reserva', '❌ La administración canceló tu reserva')} Si tienes dudas, escríbeme.`);
  }
  return u.ok(item);
}

// Reservas de la unidad desde hoy en adelante (privacidad: solo su unidad)
function misReservas(telefono) {
  const quien = u.residenteDe(telefono);
  if (!quien.ok) return quien;
  const hoy = u.hoy();
  const lista = store.leer().reservas
    .filter((r) => r.unidad === quien.data.unidad && r.fecha >= hoy)
    .sort((a, b) => (a.fecha + a.inicio).localeCompare(b.fecha + b.inicio));
  return u.ok(lista);
}

function aprobarReserva(id) {
  const { db, item } = u.buscarPorId('reservas', id);
  if (!item) return u.error(`No existe la reserva ${id}.`);
  if (item.estado !== 'pendiente') return u.error(`La reserva ${item.id} está ${item.estado}, no pendiente.`);
  item.estado = 'confirmada';
  item.resuelta_en = u.ahoraIso();
  store.guardar(db);
  u.enviar(item.telefono, `✅ Tu reserva ${item.id} (${item.area} · ${u.fechaCorta(item.fecha)} · ${item.inicio}–${item.fin}) fue aprobada por la administración.`);
  u.avisarTema('reservas', `📅 Reserva ${item.id} confirmada · ${item.area} · ${u.fechaCorta(item.fecha)} · ${item.inicio}–${item.fin} · ${item.invitados} invitados · ${item.unidad}.`);
  return u.ok(item);
}

function rechazarReserva(id, motivo) {
  const { db, item } = u.buscarPorId('reservas', id);
  if (!item) return u.error(`No existe la reserva ${id}.`);
  if (item.estado !== 'pendiente') return u.error(`La reserva ${item.id} está ${item.estado}, no pendiente.`);
  item.estado = 'rechazada';
  item.motivo_rechazo = motivo ? String(motivo) : null;
  item.resuelta_en = u.ahoraIso();
  store.guardar(db);
  u.enviar(item.telefono, `❌ Tu reserva ${item.id} (${item.area} · ${u.fechaCorta(item.fecha)} · ${item.inicio}–${item.fin}) no fue aprobada.${motivo ? ` Motivo: ${motivo}.` : ''} Si quieres, te ayudo a buscar otra fecha.`);
  return u.ok(item);
}

// Reservas activas de una fecha (por defecto hoy), ordenadas por hora
function reservasDelDia(fecha) {
  const f = fecha || u.hoy();
  if (!u.fechaValida(f)) return u.error('La fecha debe tener el formato AAAA-MM-DD.');
  const lista = store.leer().reservas.filter((r) => r.fecha === f && ACTIVAS.includes(r.estado))
    .sort((a, b) => a.inicio.localeCompare(b.inicio));
  return u.ok(lista);
}

module.exports = { disponibilidad, crearReserva, cancelarReserva, misReservas, aprobarReserva, rechazarReserva, reservasDelDia, buscarArea, solicitanteReserva, NOMBRE_ROL };
