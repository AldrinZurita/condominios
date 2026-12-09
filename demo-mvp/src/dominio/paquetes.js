// Paquetes y deliveries
const store = require('../store');
const u = require('./util');

// 'P-n', avisa a caseta
function anunciarPaquete({ telefono, tipo, descripcion } = {}) {
  const quien = u.residenteDe(telefono);
  if (!quien.ok) return quien;
  const t = tipo === 'delivery' ? 'delivery' : 'paquete';
  if (tipo && !['paquete', 'delivery'].includes(tipo)) return u.error('El tipo debe ser "paquete" o "delivery".');
  const desc = String(descripcion || '').trim() || (t === 'delivery' ? 'delivery' : 'paquete');
  const db = store.leer();
  const id = store.siguienteId('P');
  const paquete = {
    id, unidad: quien.data.unidad, residente: quien.data.nombre, telefono: quien.data.telefono,
    tipo: t, descripcion: desc, estado: 'anunciado', quien_recibe: null, creado_en: u.ahoraIso(),
  };
  db.paquetes.push(paquete);
  store.guardar(db);
  const sube = (u.getConfig().politicas || {}).delivery_sube;
  const txt = t === 'delivery'
    ? `🛵 Delivery ${id} · ${desc} · ${paquete.unidad}. ${sube ? 'Puede pasar hasta la unidad.' : 'Se recibe en caseta; avisa al residente.'} Responde "entregado ${id}" al entregarlo.`
    : `📦 Paquete ${id} · ${desc} · ${paquete.unidad}. Recíbelo en caseta y responde "entregado ${id}" cuando lo entregues.`;
  u.avisarTema('paquetes', txt);
  return u.ok(paquete);
}

// Llegó algo a caseta para una unidad: avisa al residente
function llegadaPaquete({ unidad, descripcion } = {}) {
  const uc = u.buscarUnidad(unidad);
  if (!uc) return u.error(`No encontré la unidad "${unidad}".`);
  const db = store.leer();
  // Si había uno anunciado para esa unidad, se actualiza; si no, se crea
  let paquete = db.paquetes.filter((p) => p.unidad === uc.id && p.estado === 'anunciado')
    .sort((a, b) => String(a.creado_en).localeCompare(String(b.creado_en)))[0];
  if (paquete) {
    paquete.estado = 'en_caseta';
    paquete.llegada_en = u.ahoraIso();
    if (descripcion) paquete.descripcion_caseta = String(descripcion);
  } else {
    const id = store.siguienteId('P');
    const r = uc.residentes[0] || {};
    paquete = {
      id, unidad: uc.id, residente: r.nombre || null, telefono: r.telefono || null, tipo: 'paquete',
      descripcion: String(descripcion || 'paquete'), estado: 'en_caseta', quien_recibe: 'caseta',
      creado_en: u.ahoraIso(), llegada_en: u.ahoraIso(),
    };
    db.paquetes.push(paquete);
  }
  store.guardar(db);
  const dias = (u.getConfig().politicas || {}).dias_aviso_paquete;
  const destinos = paquete.telefono ? [paquete.telefono] : (uc.residentes || []).map((r) => r.telefono);
  for (const t of destinos) {
    u.enviar(t, `📦 Llegó tu ${paquete.tipo === 'delivery' ? 'delivery' : 'paquete'} (${descripcion || paquete.descripcion}) · ${paquete.id}. Está en caseta, pasa a recogerlo${dias ? ` (se guarda hasta ${dias} días)` : ''}.`);
  }
  return u.ok(paquete);
}

function marcarEntregado(id) {
  const { db, item } = u.buscarPorId('paquetes', id);
  if (!item) return u.error(`No existe el paquete ${id}.`);
  if (item.estado === 'entregado') return u.error(`El paquete ${item.id} ya estaba entregado.`);
  item.estado = 'entregado';
  item.entregado_en = u.ahoraIso();
  store.guardar(db);
  if (item.telefono) u.enviar(item.telefono, `✅ Tu ${item.tipo} ${item.id} (${item.descripcion}) fue entregado a las ${u.ahora().hora}.`);
  return u.ok(item);
}

module.exports = { anunciarPaquete, llegadaPaquete, marcarEntregado };
