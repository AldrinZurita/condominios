// Mensajería (contrato 1). Hoy es un simulador: los mensajes viven en db.json.
// Para conectar WhatsApp real se cambia solo este archivo (y se agrega un webhook).
const path = require('node:path');
const store = require('./store');
const { ahoraIso, normalizarTelefono } = require('./dominio/util');

const RUTA_ROUTER = path.join(__dirname, 'ia', 'router');

function guardarMensaje(telefono, direccion, texto) {
  const db = store.leer();
  db.seq.M = (db.seq.M || 0) + 1;
  const msg = { id: db.seq.M, telefono: normalizarTelefono(telefono), direccion, texto: String(texto ?? ''), ts: ahoraIso() };
  db.mensajes.push(msg);
  store.guardar(db);
  return msg;
}

// Guarda un mensaje de salida (bot → teléfono)
function enviar(telefono, texto) {
  return guardarMensaje(telefono, 'salida', texto);
}

// Últimos `limite` mensajes de un teléfono, en orden cronológico
function historial(telefono, limite = 20) {
  const tel = normalizarTelefono(telefono);
  const lista = store.leer().mensajes.filter((m) => m.telefono === tel).sort((a, b) => a.id - b.id);
  return limite > 0 ? lista.slice(-limite) : lista;
}

// Carga perezosa del router (evita dependencias circulares). null si todavía no existe.
function cargarRouter() {
  try {
    return require(RUTA_ROUTER);
  } catch (e) {
    const faltaRouter = e && e.code === 'MODULE_NOT_FOUND' && String(e.message).includes(RUTA_ROUTER);
    if (faltaRouter) return null;
    throw e;
  }
}

// Guarda la entrada y procesa en segundo plano (no bloquea la respuesta HTTP)
function recibir(telefono, texto) {
  const entrada = guardarMensaje(telefono, 'entrada', texto);
  setImmediate(async () => {
    try {
      const router = cargarRouter();
      if (!router || typeof router.manejarMensaje !== 'function') {
        enviar(entrada.telefono, `(bot no disponible) recibí: ${entrada.texto}`);
        return;
      }
      await router.manejarMensaje({ telefono: entrada.telefono, texto: entrada.texto });
    } catch (e) {
      console.error('[mensajeria] error del router:', e);
      enviar(entrada.telefono, 'Tuve un problema, intenta de nuevo');
    }
  });
  return entrada;
}

module.exports = { recibir, enviar, historial };
