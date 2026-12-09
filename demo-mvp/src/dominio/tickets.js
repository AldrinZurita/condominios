// Reclamos y mantenimiento
const store = require('../store');
const u = require('./util');

const CATEGORIAS = ['reclamo', 'mantenimiento', 'ruido', 'seguridad', 'otro'];
const ESTADOS = ['en_proceso', 'resuelto'];

// Tema de ruteo según la categoría (ruido/seguridad en curso → caseta con copia al admin)
function temaDe(categoria) {
  if (categoria === 'seguridad' || categoria === 'ruido') return 'seguridad';
  if (categoria === 'mantenimiento') return u.getConfig().contactos.mantenimiento ? 'mantenimiento' : 'reclamos';
  return 'reclamos';
}

// 'TK-n', avisa según ruteo
function crearTicket({ telefono, categoria, descripcion } = {}) {
  const quien = u.residenteDe(telefono);
  if (!quien.ok) return quien;
  const cat = CATEGORIAS.includes(u.normalizar(categoria)) ? u.normalizar(categoria) : 'otro';
  if (!descripcion || !String(descripcion).trim()) return u.error('Describe el problema.');
  const tema = temaDe(cat);
  const { rol } = u.destinoDe(tema);
  const db = store.leer();
  const id = store.siguienteId('TK');
  const ticket = {
    id, unidad: quien.data.unidad, residente: quien.data.nombre, telefono: quien.data.telefono,
    categoria: cat, descripcion: String(descripcion).trim(), foto: null, estado: 'abierto', asignado_a: rol, creado_en: u.ahoraIso(),
  };
  db.tickets.push(ticket);
  store.guardar(db);
  const emoji = { ruido: '🔊', seguridad: '🚨', mantenimiento: '🛠️', reclamo: '📣', otro: '📝' }[cat];
  const txt = `${emoji} Ticket ${id} · ${cat} · ${ticket.unidad} (${ticket.residente}) · "${ticket.descripcion}". Responde "resuelto ${id}" cuando se resuelva.`;
  u.avisarTema(tema, txt);
  // Ruido/seguridad: el admin recibe copia
  if (tema === 'seguridad' && rol !== 'admin') u.avisarRol('admin', `(copia) ${txt}`);
  return u.ok(ticket);
}

function misTickets(telefono) {
  const quien = u.residenteDe(telefono);
  if (!quien.ok) return quien;
  return u.ok(u.masNuevosPrimero(store.leer().tickets.filter((t) => t.unidad === quien.data.unidad)));
}

// 'en_proceso'|'resuelto', avisa al residente
function actualizarTicket(id, estado) {
  const e = u.normalizar(estado).replace(/\s+/g, '_');
  if (!ESTADOS.includes(e)) return u.error(`Estado no válido. Usa: ${ESTADOS.join(', ')}.`);
  const { db, item } = u.buscarPorId('tickets', id);
  if (!item) return u.error(`No existe el ticket ${id}.`);
  item.estado = e;
  item.actualizado_en = u.ahoraIso();
  store.guardar(db);
  if (item.telefono) {
    u.enviar(item.telefono, e === 'resuelto'
      ? `✅ Tu ticket ${item.id} ("${item.descripcion}") fue marcado como resuelto. Si el problema sigue, avísame.`
      : `🛠️ Tu ticket ${item.id} ("${item.descripcion}") está en proceso.`);
  }
  return u.ok(item);
}

module.exports = { crearTicket, misTickets, actualizarTicket };
