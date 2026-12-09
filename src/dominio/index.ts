// Fachada del dominio: las mismas funciones del MVP (contrato 2), pero atadas a UN condominio.
// Cada llamada abre su propia transacción corta (como rol condo_app, con RLS) y la confirma al terminar,
// así nunca hay una transacción abierta mientras se espera a la IA.
import type { Pool } from 'pg';
import { conDominio } from '../contexto.ts';
import type { Ctx } from '../contexto.ts';
import * as config from './config.ts';
import * as reservas from './reservas.ts';
import * as visitas from './visitas.ts';
import * as paquetes from './paquetes.ts';
import * as tecnicos from './tecnicos.ts';
import * as tickets from './tickets.ts';
import * as expensas from './expensas.ts';
import * as pedidos from './pedidos.ts';
import * as derivaciones from './derivaciones.ts';
import * as comunicados from './comunicados.ts';
import * as resumen from './resumen.ts';
import * as u from '../util.ts';

// nombre → función(ctx, ...args). Los nombres son los del MVP.
const FUNCIONES = {
  identificar: config.identificar,
  getConfig: config.getConfig,
  buscarFaq: config.buscarFaq,
  disponibilidad: reservas.disponibilidad,
  crearReserva: reservas.crearReserva,
  cancelarReserva: reservas.cancelarReserva,
  misReservas: reservas.misReservas,
  aprobarReserva: reservas.aprobarReserva,
  rechazarReserva: reservas.rechazarReserva,
  reservasDelDia: reservas.reservasDelDia,
  registrarVisita: visitas.registrarVisita,
  marcarVisita: visitas.marcarVisita,
  visitaNoAnunciada: visitas.visitaNoAnunciada,
  visitaNoAnunciadaExterno: visitas.visitaNoAnunciadaExterno,
  responderAutorizacion: visitas.responderAutorizacion,
  anunciarPaquete: paquetes.anunciarPaquete,
  llegadaPaquete: paquetes.llegadaPaquete,
  marcarEntregado: paquetes.marcarEntregado,
  registrarTecnico: tecnicos.registrarTecnico,
  marcarTecnico: tecnicos.marcarTecnico,
  disponibilidadServicios: tecnicos.disponibilidadServicios,
  agendarServicioExterno: tecnicos.agendarServicioExterno,
  crearTicket: tickets.crearTicket,
  misTickets: tickets.misTickets,
  actualizarTicket: tickets.actualizarTicket,
  consultarExpensas: expensas.consultarExpensas,
  registrarComprobante: expensas.registrarComprobante,
  estadoCuentas: expensas.estadoCuentas,
  pedidoGuardia: pedidos.pedidoGuardia,
  marcarPedido: pedidos.marcarPedido,
  derivar: derivaciones.derivar,
  responderDerivacion: derivaciones.responderDerivacion,
  enviarComunicado: comunicados.enviarComunicado,
  resumenDia: resumen.resumenDia,
} as const;

type Fn = (ctx: Ctx, ...args: any[]) => Promise<any>;
export type Dominio = { [K in keyof typeof FUNCIONES]: (...args: any[]) => Promise<any> } & { ahora(): ReturnType<typeof u.ahora>; condominioId: string };

export function crearDominio(condominioId: string, pool?: Pool): Dominio {
  const d: any = { ahora: u.ahora, condominioId };
  for (const [nombre, fn] of Object.entries(FUNCIONES)) {
    d[nombre] = (...args: any[]) => conDominio(condominioId, (ctx) => (fn as Fn)(ctx, ...args), pool);
  }
  return d;
}

// Para ejecutar varias funciones dentro de UNA transacción (rutas del panel, pruebas)
export const funciones = FUNCIONES as unknown as Record<string, Fn>;
