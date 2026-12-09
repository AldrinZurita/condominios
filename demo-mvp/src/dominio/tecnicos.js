// Técnicos y servicios a domicilio
const store = require('../store');
const u = require('./util');

// 'T-n', avisa a caseta
function registrarTecnico({ telefono, servicio, motivo, fecha, desde, hasta } = {}) {
  const quien = u.residenteDe(telefono);
  if (!quien.ok) return quien;
  if (!servicio || !String(servicio).trim()) return u.error('Indica el servicio o la empresa del técnico.');
  const f = fecha || u.hoy();
  if (!u.fechaValida(f)) return u.error('La fecha debe tener el formato AAAA-MM-DD.');
  if (f < u.hoy()) return u.error('La fecha ya pasó.');
  if (desde && !u.horaValida(desde)) return u.error('La hora "desde" debe tener el formato HH:MM.');
  if (hasta && !u.horaValida(hasta)) return u.error('La hora "hasta" debe tener el formato HH:MM.');
  const db = store.leer();
  const id = store.siguienteId('T');
  const franja = desde || hasta ? `${desde || '?'}–${hasta || '?'}` : null;
  const tecnico = {
    id, unidad: quien.data.unidad, residente: quien.data.nombre, telefono: quien.data.telefono,
    servicio: String(servicio).trim(), motivo: motivo || null, fecha: f, desde: desde || null, hasta: hasta || null,
    franja, estado: 'esperado', creado_en: u.ahoraIso(),
  };
  db.tecnicos.push(tecnico);
  store.guardar(db);
  const cuando = `${f === u.hoy() ? 'hoy' : u.fechaCorta(f)}${franja ? ` ${franja}` : ''}`;
  u.avisarTema('tecnicos', `🔧 Técnico ${id} · ${tecnico.servicio}${motivo ? ` (${motivo})` : ''} · ${cuando} · ${tecnico.unidad}. Responde "ingresó ${id}" cuando entre.`);
  return u.ok(tecnico);
}

// Extra (fuera del contrato 2): caseta marca 'ingresó' | 'salió' | 'no_llegó'; avisa al residente
function marcarTecnico(id, estado) {
  const e = u.normalizar(estado).replace(/\s+/g, '_');
  const mapa = { ingreso: 'ingresó', salio: 'salió', no_llego: 'no_llegó' };
  if (!mapa[e]) return u.error('Estado no válido. Usa: ingresó, salió, no_llegó.');
  const { db, item } = u.buscarPorId('tecnicos', id);
  if (!item) return u.error(`No existe el registro de técnico ${id}.`);
  item.estado = mapa[e];
  item.marcado_en = u.ahoraIso();
  store.guardar(db);
  if (item.telefono) u.enviar(item.telefono, `🔧 El técnico ${item.servicio} (${item.id}) ${item.estado === 'no_llegó' ? 'quedó marcado como "no llegó"' : `${item.estado} a las ${u.ahora().hora}`}.`);
  return u.ok(item);
}

module.exports = { registrarTecnico, marcarTecnico };

// ---------- v2: servicios externos (ELFEC, SEMAPA, proveedores...) ----------
const ESTADOS_INACTIVOS = ['no_llegó', 'cancelado'];

function cfgServicios() {
  const s = u.getConfig().servicios_externos || {};
  return {
    horarios: s.horarios || [],
    duracion: Number(s.duracion_franja_min) || 60,
    max: Number(s.max_por_franja) || 1,
    requisitos: s.requisitos || null,
    tipos: s.tipos || [],
  };
}

// Rangos [ini, fin] en minutos en que se reciben servicios externos esa fecha
function rangosDelDia(fecha) {
  const dia = u.diaSemana(fecha);
  const res = [];
  for (const h of cfgServicios().horarios) {
    const ph = u.parsearHorario(`${h.dias || ''} ${h.desde}-${h.hasta}`.trim());
    if (ph.siempre || ph.dias.has(dia)) res.push(...(ph.rangos || []));
  }
  return res;
}

// Técnicos con alcance condominio que ocupan [ini, fin) esa fecha
function ocupacion(db, fecha, ini, fin) {
  return db.tecnicos.filter((t) => t.alcance === 'condominio' && t.fecha === fecha && t.desde && t.hasta
    && !ESTADOS_INACTIVOS.includes(t.estado)
    && u.aMin(t.desde) < fin && ini < u.aMin(t.hasta)).length;
}

// {franjas:[{fecha, desde, hasta, libre}]} para los próximos `dias` días con atención
// (días hábiles según servicios_externos.horarios), desde `desde` (por defecto hoy).
// Las franjas de hoy que ya empezaron no se listan.
function disponibilidadServicios({ desde, dias } = {}) {
  const inicio = desde || u.hoy();
  if (!u.fechaValida(inicio)) return u.error('La fecha "desde" debe tener el formato AAAA-MM-DD.');
  const n = dias === undefined || dias === null || dias === '' ? 5 : Number(dias);
  if (!Number.isInteger(n) || n < 1 || n > 31) return u.error('"dias" debe ser un número entre 1 y 31.');
  const { duracion, max, requisitos } = cfgServicios();
  const db = store.leer();
  const ahora = u.ahora();
  const ahoraAbs = u.minutosAbs(ahora.fecha, ahora.hora);
  const franjas = [];
  let conAtencion = 0;
  for (let i = 0; conAtencion < n && i < 62; i++) {
    const fecha = u.sumarDias(inicio, i);
    const rangos = rangosDelDia(fecha);
    if (!rangos.length) continue;
    conAtencion++;
    for (const [a, b] of rangos) {
      for (let m = a; m + duracion <= b; m += duracion) {
        if (u.minutosAbs(fecha, u.deMin(m)) <= ahoraAbs) continue;
        franjas.push({ fecha, desde: u.deMin(m), hasta: u.deMin(m + duracion), libre: ocupacion(db, fecha, m, m + duracion) < max });
      }
    }
  }
  return u.ok({ franjas, duracion_franja_min: duracion, requisitos });
}

function cuandoTexto(fecha) {
  if (fecha === u.hoy()) return 'Hoy';
  if (fecha === u.sumarDias(u.hoy(), 1)) return 'Mañana';
  return `El ${u.fechaCorta(fecha)}`;
}

// 'T-n'. Valida horario y franja libre; avisa a caseta. Alcance 'condominio' → comunicado
// automático a todos los residentes; alcance <id de unidad> → aviso a esa unidad.
function agendarServicioExterno({ telefono, empresa, contacto, motivo, fecha, desde, hasta, alcance } = {}) {
  if (!empresa || !String(empresa).trim()) return u.error('Indica la empresa o servicio (ej. ELFEC).');
  if (!contacto || !String(contacto).trim()) return u.error('Indica el nombre de la persona que vendrá.');
  if (!u.fechaValida(fecha)) return u.error('La fecha debe tener el formato AAAA-MM-DD.');
  if (!u.horaValida(desde)) return u.error('La hora "desde" debe tener el formato HH:MM.');
  const { duracion, max, requisitos } = cfgServicios();
  const fin = hasta || u.deMin(u.aMin(desde) + duracion);
  if (!u.horaValida(fin)) return u.error('La hora "hasta" debe tener el formato HH:MM.');
  const ini = u.aMin(desde);
  const fn = u.aMin(fin);
  if (fn <= ini) return u.error('La hora "hasta" debe ser posterior a "desde".');
  const ahora = u.ahora();
  if (u.minutosAbs(fecha, desde) <= u.minutosAbs(ahora.fecha, ahora.hora)) return u.error('Esa fecha y hora ya pasaron.');

  const horarios = cfgServicios().horarios.map((h) => `${h.dias} ${h.desde}-${h.hasta}`).join(', ');
  if (!rangosDelDia(fecha).some(([a, b]) => ini >= a && fn <= b)) {
    return u.error(`Fuera del horario para servicios externos (${horarios}).`);
  }

  // Alcance: todo el condominio o una unidad
  const alc = !alcance || u.normalizar(alcance) === 'condominio' ? 'condominio' : alcance;
  let uc = null;
  if (alc !== 'condominio') {
    uc = u.buscarUnidad(alc);
    if (!uc) return u.error(`No encontré la unidad "${alcance}".`);
  }

  const db = store.leer();
  if (alc === 'condominio' && ocupacion(db, fecha, ini, fn) >= max) {
    return u.error(`La franja ${desde}–${fin} del ${u.fechaCorta(fecha)} ya está ocupada por otro servicio. Consulta otras franjas libres.`);
  }

  const id = store.siguienteId('T');
  const tit = uc ? ((uc.residentes || []).find((r) => r.rol === 'propietario') || (uc.residentes || [])[0]) : null;
  const ident = require('./config').identificar(telefono);
  const tecnico = {
    id, unidad: uc ? uc.id : null, residente: tit ? tit.nombre : null, telefono: tit ? u.normalizarTelefono(tit.telefono) : null,
    servicio: String(empresa).trim(), empresa: String(empresa).trim(), contacto: String(contacto).trim(),
    telefono_contacto: telefono ? u.normalizarTelefono(telefono) : null, solicitado_por: ident.rol,
    motivo: motivo ? String(motivo).trim() : null, fecha, desde, hasta: fin, franja: `${desde}–${fin}`,
    alcance: uc ? uc.id : 'condominio', origen: 'externo', estado: 'esperado', creado_en: u.ahoraIso(),
  };
  db.tecnicos.push(tecnico);
  store.guardar(db);

  const donde = uc ? uc.id : 'todo el condominio';
  const cuando = `${fecha === u.hoy() ? 'hoy' : u.fechaCorta(fecha)} ${tecnico.franja}`;
  u.avisarTema('tecnicos', `🔧 Servicio externo ${id} · ${tecnico.empresa} (${tecnico.contacto}${tecnico.telefono_contacto && ident.rol === 'externo' ? `, ${tecnico.telefono_contacto}` : ''})${tecnico.motivo ? ` · ${tecnico.motivo}` : ''} · ${cuando} · ${donde}.${requisitos ? ` ${requisitos}` : ''} Responde "ingresó ${id}" cuando entre.`);

  let comunicado = null;
  if (uc) {
    for (const r of uc.residentes || []) {
      u.enviar(r.telefono, `🔧 ${tecnico.empresa} (${tecnico.contacto}) irá a tu casa ${cuandoTexto(fecha).toLowerCase()} ${tecnico.franja}${tecnico.motivo ? ` por ${tecnico.motivo}` : ''} (${id}). Caseta ya está avisada.`);
    }
  } else {
    const texto = `${cuandoTexto(fecha)} ${desde}-${fin} ${tecnico.empresa} vendrá al condominio${tecnico.motivo ? ` para ${tecnico.motivo}` : ''} (${id}). El personal presentará credencial en caseta. Por favor, facilita el acceso si te lo piden.`;
    const rc = require('./comunicados').enviarComunicado({ texto });
    if (rc.ok) comunicado = rc.data.id;
  }
  return u.ok({ ...tecnico, requisitos, comunicado });
}

module.exports.disponibilidadServicios = disponibilidadServicios;
module.exports.agendarServicioExterno = agendarServicioExterno;
