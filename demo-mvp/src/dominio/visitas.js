// Visitas anunciadas y no anunciadas
const store = require('../store');
const u = require('./util');

const ESTADOS_MARCA = ['ingresó', 'no_llegó', 'rechazada'];

// Acepta variantes sin tilde: 'ingreso', 'no_llego', 'no llegó'
function normalizarEstado(estado) {
  const e = u.normalizar(estado).replace(/\s+/g, '_');
  if (e === 'ingreso') return 'ingresó';
  if (e === 'no_llego') return 'no_llegó';
  if (e === 'rechazada' || e === 'rechazado') return 'rechazada';
  return null;
}

// 'V-n', avisa a caseta. v2: caseta/admin/directiva pasan `unidad` (a nombre del titular, que recibe aviso).
function registrarVisita({ telefono, unidad, nombre, fecha, hora, placa, ci, recurrente } = {}) {
  const { solicitanteReserva, NOMBRE_ROL } = require('./reservas');
  const quien = solicitanteReserva(telefono, unidad);
  if (!quien.ok) return quien;
  const por = quien.data.por;
  if (!nombre || !String(nombre).trim()) return u.error('Indica el nombre de la visita.');
  const f = fecha || u.hoy();
  if (!u.fechaValida(f)) return u.error('La fecha debe tener el formato AAAA-MM-DD.');
  if (f < u.hoy()) return u.error('La fecha de la visita ya pasó.');
  if (hora && !u.horaValida(hora)) return u.error('La hora debe tener el formato HH:MM.');
  if (recurrente && recurrente.hasta && !u.fechaValida(recurrente.hasta)) return u.error('La fecha "hasta" de la visita recurrente debe tener el formato AAAA-MM-DD.');

  const db = store.leer();
  const id = store.siguienteId('V');
  const visita = {
    id, unidad: quien.data.unidad, residente: quien.data.nombre, telefono: quien.data.telefono,
    nombre_visita: String(nombre).trim(), ci: ci || null, placa: placa || null, fecha: f, hora_aprox: hora || null,
    tipo: recurrente ? 'recurrente' : 'unica', recurrente: recurrente || null, estado: 'esperada', creado_en: u.ahoraIso(),
  };
  if (por) visita.registrada_por = por;
  db.visitas.push(visita);
  store.guardar(db);
  if (por && visita.telefono) {
    u.enviar(visita.telefono, `🚗 ${NOMBRE_ROL[por.rol]} registró a tu nombre la visita de ${visita.nombre_visita} · ${f === u.hoy() ? 'hoy' : u.fechaCorta(f)}${hora ? ` ~${hora}` : ''} (${id}).`);
  }

  const partes = [`🚗 Visita ${id}`, visita.nombre_visita];
  if (placa) partes.push(`auto ${placa}`);
  if (ci) partes.push(`CI ${ci}`);
  partes.push(f === u.hoy() ? `hoy${hora ? ` ~${hora}` : ''}` : `${u.fechaCorta(f)}${hora ? ` ~${hora}` : ''}`);
  if (recurrente) partes.push(`recurrente${recurrente.dias ? ` (${[].concat(recurrente.dias).join(', ')})` : ''}${recurrente.hasta ? ` hasta ${u.fechaCorta(recurrente.hasta)}` : ''}`);
  partes.push(visita.unidad);
  u.avisarTema('visitas', `${partes.join(' · ')}. Responde "ingresó ${id}" cuando entre.`);
  return u.ok(visita);
}

// 'ingresó'|'no_llegó'|'rechazada', avisa al residente
function marcarVisita(id, estado) {
  const e = normalizarEstado(estado);
  if (!e) return u.error(`Estado no válido. Usa: ${ESTADOS_MARCA.join(', ')}.`);
  const { db, item } = u.buscarPorId('visitas', id);
  if (!item) return u.error(`No existe la visita ${id}.`);
  item.estado = e;
  item.marcada_en = u.ahoraIso();
  store.guardar(db);
  const hora = u.ahora().hora;
  const txt = {
    'ingresó': `✅ Tu visita ${item.nombre_visita} (${item.id}) ingresó a las ${hora}.`,
    'no_llegó': `ℹ️ Tu visita ${item.nombre_visita} (${item.id}) quedó marcada como "no llegó".`,
    'rechazada': `⛔ La caseta no dejó ingresar a ${item.nombre_visita} (${item.id}). Si es un error, avísame y lo coordino.`,
  }[e];
  if (item.telefono) u.enviar(item.telefono, txt);
  return u.ok(item);
}

// Caseta reporta a alguien que no fue anunciado: se pregunta a la unidad y queda pendiente
function visitaNoAnunciada({ nombre, unidad } = {}) {
  if (!nombre || !String(nombre).trim()) return u.error('Indica el nombre de la persona.');
  const uc = u.buscarUnidad(unidad);
  if (!uc) return u.error(`No encontré la unidad "${unidad}".`);
  const db = store.leer();
  const id = store.siguienteId('V');
  const visita = {
    id, unidad: uc.id, residente: (uc.residentes[0] || {}).nombre || null, telefono: (uc.residentes[0] || {}).telefono || null,
    nombre_visita: String(nombre).trim(), ci: null, placa: null, fecha: u.hoy(), hora_aprox: u.ahora().hora,
    tipo: 'no_anunciada', recurrente: null, estado: 'esperando_autorizacion', creado_en: u.ahoraIso(),
  };
  db.visitas.push(visita);
  // Si ya había una pendiente para la unidad, se reemplaza por la nueva
  db.autorizaciones_pendientes = db.autorizaciones_pendientes.filter((a) => a.unidad !== uc.id);
  db.autorizaciones_pendientes.push({ visita_id: id, unidad: uc.id, nombre: visita.nombre_visita, creado_en: visita.creado_en });
  store.guardar(db);
  for (const r of uc.residentes || []) {
    u.enviar(r.telefono, `🔔 En caseta está ${visita.nombre_visita} y dice que va a tu casa (${uc.id}). ¿Autorizas su ingreso? Responde sí o no.`);
  }
  return u.ok({ ...visita, pendiente: true });
}

// v2: un externo (repartidor, visita) escribe directo al bot. Se pregunta al residente y,
// al responder, se avisa a caseta y al externo. Al externo no se le devuelven datos del residente.
function visitaNoAnunciadaExterno({ telefono, nombre, unidad, motivo } = {}) {
  if (!nombre || !String(nombre).trim()) return u.error('Indica tu nombre (y empresa si corresponde).');
  const uc = u.buscarUnidad(unidad);
  if (!uc) return u.error(`No encontré la unidad "${unidad}". Indica manzana/torre y número de casa.`);
  const telExt = telefono ? u.normalizarTelefono(telefono) : null;
  const tit = (uc.residentes || [])[0] || {};
  const db = store.leer();
  const id = store.siguienteId('V');
  const visita = {
    id, unidad: uc.id, residente: tit.nombre || null, telefono: tit.telefono || null,
    nombre_visita: String(nombre).trim(), ci: null, placa: null, fecha: u.hoy(), hora_aprox: u.ahora().hora,
    tipo: 'no_anunciada', recurrente: null, estado: 'esperando_autorizacion', motivo: motivo ? String(motivo).trim() : null,
    telefono_externo: telExt, creado_en: u.ahoraIso(),
  };
  db.visitas.push(visita);
  db.autorizaciones_pendientes = db.autorizaciones_pendientes.filter((a) => a.unidad !== uc.id);
  db.autorizaciones_pendientes.push({ visita_id: id, unidad: uc.id, nombre: visita.nombre_visita, telefono_externo: telExt, creado_en: visita.creado_en });
  store.guardar(db);
  for (const r of uc.residentes || []) {
    u.enviar(r.telefono, `🔔 ${visita.nombre_visita}${visita.motivo ? ` (${visita.motivo})` : ''} dice que va a tu casa (${uc.id}) (${id}). ¿Autorizas su ingreso? Responde sí o no.`);
  }
  return u.ok({ id, unidad: uc.id, nombre_visita: visita.nombre_visita, estado: visita.estado, pendiente: true });
}

// El residente responde; avisa a caseta (y al externo si la visita la inició él)
function responderAutorizacion(telefono, autoriza) {
  const quien = u.residenteDe(telefono);
  if (!quien.ok) return quien;
  const db = store.leer();
  const idx = db.autorizaciones_pendientes.findIndex((a) => a.unidad === quien.data.unidad);
  if (idx === -1) return u.error('No hay ninguna visita esperando tu autorización.');
  const pend = db.autorizaciones_pendientes[idx];
  db.autorizaciones_pendientes.splice(idx, 1);
  const visita = db.visitas.find((v) => v.id === pend.visita_id);
  const si = autoriza === true || u.normalizar(autoriza) === 'si' || autoriza === 'true';
  if (visita) {
    visita.estado = si ? 'ingresó' : 'rechazada';
    visita.autorizada_por = quien.data.nombre;
    visita.marcada_en = u.ahoraIso();
  }
  store.guardar(db);
  u.avisarTema('visitas', si
    ? `✅ ${quien.data.unidad} AUTORIZA el ingreso de ${pend.nombre} (${pend.visita_id}). Puede pasar.`
    : `⛔ ${quien.data.unidad} NO autoriza el ingreso de ${pend.nombre} (${pend.visita_id}).`);
  if (pend.telefono_externo) {
    u.enviar(pend.telefono_externo, si
      ? `✅ Tu ingreso a ${pend.unidad} fue autorizado (${pend.visita_id}). Preséntate en caseta con tu carnet.`
      : `⛔ El residente de ${pend.unidad} no autorizó el ingreso (${pend.visita_id}). Si es un error, coordina directamente con quien te hizo el pedido.`);
  }
  return u.ok({ visita_id: pend.visita_id, nombre: pend.nombre, unidad: pend.unidad, autoriza: si, estado: visita ? visita.estado : null });
}

module.exports = { registrarVisita, marcarVisita, visitaNoAnunciada, visitaNoAnunciadaExterno, responderAutorizacion };
