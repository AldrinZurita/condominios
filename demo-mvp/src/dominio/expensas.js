// Expensas (informativo/simulado en el MVP: no hay pagos reales)
const store = require('../store');
const u = require('./util');

const SUPERVISORES = ['admin', 'directiva'];

// {estado, saldo, meses, como_pagar}. v2: admin/directiva pueden pasar `unidad`.
function consultarExpensas(telefono, unidad) {
  const cfg = u.getConfig();
  let uc;
  const ident = require('./config').identificar(telefono);
  if (SUPERVISORES.includes(ident.rol)) {
    if (!unidad) return u.error('Indica la unidad que quieres consultar (ej. "Mz 2 - Casa 7"), o pide el estado de cuentas general.');
    uc = u.buscarUnidad(unidad);
    if (!uc) return u.error(`No encontré la unidad "${unidad}".`);
  } else {
    const quien = u.residenteDe(telefono);
    if (!quien.ok) return quien;
    uc = quien.data.unidadCfg;
  }
  const e = uc.expensas || {};
  return u.ok({
    unidad: uc.id,
    estado: e.estado || 'sin_datos',
    saldo: e.saldo || 0,
    meses: e.meses || 0,
    monto_mensual: (cfg.expensas || {}).monto_mensual ?? null,
    moneda: (cfg.expensas || {}).moneda || 'Bs',
    como_pagar: (cfg.expensas || {}).como_pagar || 'Consulta con la administración.',
  });
}

// Avisa al admin para que valide el comprobante (no marca como pagado). Queda registrado como derivación.
function registrarComprobante(telefono, nota) {
  const quien = u.residenteDe(telefono);
  if (!quien.ok) return quien;
  const { rol, contacto } = u.destinoDe('expensas');
  const db = store.leer();
  const id = store.siguienteId('D');
  const der = {
    id, unidad: quien.data.unidad, residente: quien.data.nombre, telefono: quien.data.telefono,
    tema: 'comprobante de pago', rol_destino: rol, motivo: 'comprobante de pago',
    resumen_conversacion: String(nota || 'El residente envió un comprobante de pago.'), urgente: false,
    estado: 'abierta', creado_en: u.ahoraIso(),
  };
  db.derivaciones.push(der);
  store.guardar(db);
  u.enviar(contacto.telefono, `💵 Comprobante de pago (${id}) · ${der.unidad} (${der.residente}) · "${der.resumen_conversacion}". Valídalo y actualiza el estado de expensas. Responde "responder ${id} tu respuesta" y se lo paso.`);
  return u.ok({ id, unidad: der.unidad, enviado_a: { nombre: contacto.nombre, telefono: contacto.telefono } });
}

// {morosos:[{unidad, residente, saldo, meses}], al_dia:n, total_adeudado}
// Solo admin/directiva: si se pasa `telefono` se valida el rol (la API del panel lo llama sin teléfono).
function estadoCuentas(telefono) {
  if (telefono) {
    const ident = require('./config').identificar(telefono);
    if (!SUPERVISORES.includes(ident.rol)) return u.error('El estado de cuentas solo lo pueden ver la administración y la directiva.');
  }
  const cfg = u.getConfig();
  const morosos = [];
  let alDia = 0;
  for (const un of cfg.unidades || []) {
    const e = un.expensas || {};
    const saldo = Number(e.saldo) || 0;
    if (e.estado === 'en_mora' || saldo > 0) {
      const tit = (un.residentes || []).find((r) => r.rol === 'propietario') || (un.residentes || [])[0];
      morosos.push({ unidad: un.id, residente: tit ? tit.nombre : null, saldo, meses: Number(e.meses) || 0 });
    } else {
      alDia++;
    }
  }
  morosos.sort((a, b) => b.saldo - a.saldo);
  const total = morosos.reduce((acc, m) => acc + m.saldo, 0);
  return u.ok({ morosos, al_dia: alDia, total_adeudado: total, moneda: (cfg.expensas || {}).moneda || 'Bs' });
}

module.exports = { consultarExpensas, registrarComprobante, estadoCuentas };
