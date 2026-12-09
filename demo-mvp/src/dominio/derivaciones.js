// Derivación a un humano según la tabla de ruteo
const store = require('../store');
const u = require('./util');
const { identificar } = require('./config');

// Tema libre → clave de ruteo
function claveDeTema(tema, urgente) {
  const t = u.normalizar(tema);
  const ruteo = u.getConfig().ruteo || {};
  if (/emergencia|incendio|robo|herid|gas|fuego|asalto/.test(t)) return 'emergencias';
  if (urgente) return 'emergencias';
  if (ruteo[t]) return t;
  if (/segur|acceso|porton|puerta/.test(t)) return 'seguridad';
  if (/visita/.test(t)) return 'visitas';
  if (/paquete|delivery|encomienda/.test(t)) return 'paquetes';
  if (/tecnico/.test(t)) return 'tecnicos';
  if (/expensa|cobro|pago|deuda|mora/.test(t)) return 'expensas';
  if (/manten|arreglo|fuga|luz|agua/.test(t)) return u.getConfig().contactos.mantenimiento ? 'mantenimiento' : 'reclamos';
  if (/reclamo|queja/.test(t)) return 'reclamos';
  if (/reserva/.test(t)) return 'reservas_aprobacion';
  if (/reglamento|norma/.test(t)) return 'reglamento';
  if (/conflicto|vecino|personal/.test(t)) return 'conflictos';
  if (/asamblea|directiva/.test(t)) return 'asamblea';
  return 'otro';
}

// {id:'D-n', contacto:{nombre, telefono}, fuera_de_horario}
function derivar({ telefono, tema, resumen, urgente } = {}) {
  const cfg = u.getConfig();
  const quien = identificar(telefono);
  const clave = claveDeTema(tema, urgente);
  let { rol, contacto } = u.destinoDe(clave);
  const ahora = u.ahora();
  const horario = (cfg.contactos[rol] && cfg.contactos[rol].horario) || (rol === 'admin' ? cfg.condominio.horario_admin : '24h');
  const fuera = !u.dentroDeHorario(horario, ahora.fecha, ahora.hora);

  const db = store.leer();
  const id = store.siguienteId('D');
  const der = {
    id, unidad: quien.unidad, residente: quien.nombre, telefono: u.normalizarTelefono(telefono), rol_origen: quien.rol,
    tema: String(tema || 'otro'), rol_destino: rol, motivo: String(tema || 'otro'),
    resumen_conversacion: String(resumen || ''), urgente: !!urgente || clave === 'emergencias',
    fuera_de_horario: fuera, estado: fuera ? 'en_cola' : 'abierta', creado_en: u.ahoraIso(),
  };
  db.derivaciones.push(der);
  store.guardar(db);

  const quienTxt = quien.rol === 'externo' || quien.rol === 'desconocido'
    ? `Externo ${quien.nombre ? quien.nombre + ' ' : '(no registrado) '}${der.telefono}`
    : `${quien.unidad ? quien.unidad + ' · ' : ''}${quien.nombre} (${der.telefono})`;
  const emoji = der.urgente ? '🚨' : '🧑‍💼';
  const txt = `${emoji} Derivación ${id}${der.urgente ? ' URGENTE' : ''} · ${quienTxt} · Tema: ${der.tema}\nResumen: ${der.resumen_conversacion || '(sin resumen)'}\nResponde "responder ${id} tu respuesta" y se lo paso.`;
  u.enviar(contacto.telefono, txt);
  // Emergencias: admin en copia
  if (clave === 'emergencias' && rol !== 'admin') u.avisarRol('admin', `(copia) ${txt}`);

  const data = { id, contacto: { nombre: contacto.nombre, telefono: contacto.telefono }, fuera_de_horario: fuera, rol_destino: rol };
  if (fuera) data.horario = horario;
  if (clave === 'emergencias') data.emergencias = cfg.emergencias || null;
  return u.ok(data);
}

// v2: la administración responde a través del bot. Envía la respuesta al teléfono original
// y marca la derivación como 'respondida' (abierta|en_cola → respondida).
function responderDerivacion(id, texto) {
  const t = String(texto ?? '').trim();
  if (!t) return u.error('Escribe la respuesta para el residente.');
  const { db, item } = u.buscarPorId('derivaciones', id);
  if (!item) return u.error(`No existe la derivación ${id}.`);
  if (!item.telefono) return u.error(`La derivación ${item.id} no tiene un teléfono al cual responder.`);
  item.estado = 'respondida';
  item.respuesta = t;
  item.respondida_en = u.ahoraIso();
  store.guardar(db);
  u.enviar(item.telefono, `💬 Respuesta de la administración (${item.id}): ${t}`);
  return u.ok(item);
}

module.exports = { derivar, responderDerivacion };
