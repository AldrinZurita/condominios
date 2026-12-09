// Pedidos al guardia (taxi, favores)
const store = require('../store');
const u = require('./util');

// 'PG-n', avisa a caseta
function pedidoGuardia({ telefono, texto } = {}) {
  const quien = u.residenteDe(telefono);
  if (!quien.ok) return quien;
  if (!texto || !String(texto).trim()) return u.error('Indica qué necesitas de la caseta.');
  const db = store.leer();
  const id = store.siguienteId('PG');
  const pedido = {
    id, unidad: quien.data.unidad, residente: quien.data.nombre, telefono: quien.data.telefono,
    texto: String(texto).trim(), estado: 'pendiente', creado_en: u.ahoraIso(),
  };
  db.pedidos.push(pedido);
  store.guardar(db);
  u.avisarTema('pedidos', `🙋 Pedido ${id} · ${pedido.unidad} (${pedido.residente}) · "${pedido.texto}". Responde "listo ${id}" o "no posible ${id}".`);
  return u.ok(pedido);
}

// 'listo'|'no_posible', avisa al residente
function marcarPedido(id, estado) {
  const e = u.normalizar(estado).replace(/\s+/g, '_');
  if (!['listo', 'no_posible'].includes(e)) return u.error('Estado no válido. Usa: listo, no_posible.');
  const { db, item } = u.buscarPorId('pedidos', id);
  if (!item) return u.error(`No existe el pedido ${id}.`);
  item.estado = e;
  item.marcado_en = u.ahoraIso();
  store.guardar(db);
  u.enviar(item.telefono, e === 'listo'
    ? `✅ La caseta atendió tu pedido ${item.id} ("${item.texto}").`
    : `⚠️ La caseta no pudo atender tu pedido ${item.id} ("${item.texto}"). Si quieres, te paso con la administración.`);
  return u.ok(item);
}

module.exports = { pedidoGuardia, marcarPedido };
