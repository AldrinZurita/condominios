// Re-exporta todas las funciones del dominio (contrato 2 de docs/arquitectura.md).
// Todas son síncronas y devuelven { ok: true, data } o { ok: false, error }.
// Excepción del contrato: identificar() y getConfig() devuelven el objeto directo.
const config = require('./config');
const reservas = require('./reservas');
const visitas = require('./visitas');
const paquetes = require('./paquetes');
const tecnicos = require('./tecnicos');
const tickets = require('./tickets');
const expensas = require('./expensas');
const pedidos = require('./pedidos');
const derivaciones = require('./derivaciones');
const comunicados = require('./comunicados');
const resumen = require('./resumen');
const { ahora } = require('./util');

module.exports = {
  // identidad y config
  identificar: config.identificar,
  getConfig: config.getConfig,
  buscarFaq: config.buscarFaq,
  // reservas
  disponibilidad: reservas.disponibilidad,
  crearReserva: reservas.crearReserva,
  cancelarReserva: reservas.cancelarReserva,
  misReservas: reservas.misReservas,
  aprobarReserva: reservas.aprobarReserva,
  rechazarReserva: reservas.rechazarReserva,
  reservasDelDia: reservas.reservasDelDia,
  // visitas
  registrarVisita: visitas.registrarVisita,
  marcarVisita: visitas.marcarVisita,
  visitaNoAnunciada: visitas.visitaNoAnunciada,
  visitaNoAnunciadaExterno: visitas.visitaNoAnunciadaExterno, // v2
  responderAutorizacion: visitas.responderAutorizacion,
  // paquetes y deliveries
  anunciarPaquete: paquetes.anunciarPaquete,
  llegadaPaquete: paquetes.llegadaPaquete,
  marcarEntregado: paquetes.marcarEntregado,
  // técnicos
  registrarTecnico: tecnicos.registrarTecnico,
  marcarTecnico: tecnicos.marcarTecnico, // extra
  // v2: servicios externos
  disponibilidadServicios: tecnicos.disponibilidadServicios,
  agendarServicioExterno: tecnicos.agendarServicioExterno,
  // reclamos
  crearTicket: tickets.crearTicket,
  misTickets: tickets.misTickets,
  actualizarTicket: tickets.actualizarTicket,
  // expensas
  consultarExpensas: expensas.consultarExpensas,
  registrarComprobante: expensas.registrarComprobante,
  estadoCuentas: expensas.estadoCuentas, // v2
  // pedidos al guardia
  pedidoGuardia: pedidos.pedidoGuardia,
  marcarPedido: pedidos.marcarPedido,
  // derivación y comunicados
  derivar: derivaciones.derivar,
  responderDerivacion: derivaciones.responderDerivacion, // v2
  enviarComunicado: comunicados.enviarComunicado,
  // v2: resumen operativo del día
  resumenDia: resumen.resumenDia,
  // extra: fecha/hora actual en America/La_Paz {fecha, hora, dia_semana}
  ahora,
};
