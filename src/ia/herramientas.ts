// Herramientas (function calling) que el agente puede usar, filtradas por rol.
// Cada una envuelve una función de dominio (contrato 2). El `telefono` de quien
// escribe lo inyecta el código desde el contexto: el modelo NUNCA lo elige.
// Formato neutral: { nombre, descripcion, parametros (JSON Schema), roles, ejecutar(args, ctx) }
// Una misma herramienta puede tener una variante por rol (mismo `nombre`, otros `roles`):
// p. ej. crearReserva del residente (su unidad) y la de caseta/admin (a nombre de una unidad).
// Roles: residente · caseta · admin (directiva = admin) · externo (número no registrado).

const S = (description: string, extra: any = {}) => ({ type: 'string', description, ...extra });
const FECHA = S('Fecha en formato YYYY-MM-DD (calcúlala desde la fecha actual del sistema).');
const HORA = (d: string) => S(`${d} Formato HH:MM (24 h).`);
const obj = (properties: any, required: string[] = []) => ({ type: 'object', properties, required });

const UNIDAD = S('Id EXACTO de la unidad según la lista de unidades, ej. "Mz 3 - Casa 12".');

// Llama a una función de dominio que puede no existir todavía (contrato v2 en curso)
function llamarDominio(c: any, nombre: string, ...args: any[]) {
  const d = c.d;
  if (typeof d[nombre] !== 'function') return { ok: false, error: `La función "${nombre}" aún no está disponible en el sistema.` };
  return d[nombre](...args);
}

const PARAMS_RESERVA = {
  area: S('Nombre exacto del área.'),
  fecha: FECHA,
  inicio: HORA('Hora de inicio del bloque/turno.'),
  fin: HORA('Hora de fin del bloque/turno.'),
  invitados: { type: 'integer', description: 'Cantidad de invitados.' },
};

const PARAMS_VISITA = {
  nombre: S('Nombre de la visita.'),
  fecha: FECHA,
  hora: HORA('Hora aproximada de llegada.'),
  placa: S('Placa del vehículo, si la dio.'),
  ci: S('Carnet de identidad, si lo dio.'),
  recurrente: obj(
    {
      dias: S('Días en que viene, ej. "Lun-Vie".'),
      hasta: S('Fecha fin YYYY-MM-DD.'),
    },
    ['dias', 'hasta']
  ),
};

function argsVisita(a: any, c: any) {
  const p: any = { telefono: c.telefono, nombre: a.nombre, fecha: a.fecha, hora: a.hora };
  if (a.unidad) p.unidad = a.unidad;
  if (a.placa) p.placa = a.placa;
  if (a.ci) p.ci = a.ci;
  if (a.recurrente && a.recurrente.dias) p.recurrente = a.recurrente;
  return p;
}

const DEFINICIONES: any[] = [
  // ---------------- residente ----------------
  {
    nombre: 'disponibilidad',
    roles: ['residente', 'caseta', 'admin'],
    descripcion: 'Consulta los bloques/turnos libres y ocupados de un área común en una fecha. Úsala antes de proponer una reserva y para ofrecer alternativas si hay choque.',
    parametros: obj({ area: S('Nombre exacto del área según la configuración, ej. "Churrasquera 1".'), fecha: FECHA }, ['area', 'fecha']),
    ejecutar: (a, c) => c.d.disponibilidad({ area: a.area, fecha: a.fecha }),
  },
  {
    nombre: 'crearReserva',
    roles: ['residente'],
    descripcion: 'Crea una reserva de área común. SOLO después de mostrar el resumen y recibir un "sí" explícito del residente.',
    parametros: obj(PARAMS_RESERVA, ['area', 'fecha', 'inicio', 'fin', 'invitados']),
    ejecutar: (a, c) =>
      c.d.crearReserva({ telefono: c.telefono, area: a.area, fecha: a.fecha, inicio: a.inicio, fin: a.fin, invitados: Number(a.invitados) || 0 }),
  },
  {
    nombre: 'crearReserva',
    roles: ['caseta', 'admin'],
    descripcion:
      'Reserva un área común A NOMBRE DE UNA UNIDAD (la caseta o la administración reservan por un residente; el sistema le avisa al titular). SOLO después de mostrar el resumen (con la unidad) y recibir un "sí". Si no sabes la cantidad de invitados, usa 0.',
    parametros: obj({ unidad: UNIDAD, ...PARAMS_RESERVA }, ['unidad', 'area', 'fecha', 'inicio', 'fin']),
    ejecutar: (a, c) =>
      c.d.crearReserva({
        telefono: c.telefono,
        unidad: a.unidad,
        area: a.area,
        fecha: a.fecha,
        inicio: a.inicio,
        fin: a.fin,
        invitados: Number(a.invitados) || 0,
      }),
  },
  {
    nombre: 'cancelarReserva',
    roles: ['residente'],
    descripcion: 'Cancela una reserva propia por id (ej. "R-15"), tras confirmar con el residente.',
    parametros: obj({ id: S('Id de la reserva, ej. "R-15".') }, ['id']),
    ejecutar: (a, c) => c.d.cancelarReserva({ telefono: c.telefono, id: a.id }),
  },
  {
    nombre: 'cancelarReserva',
    roles: ['admin'],
    descripcion: 'La administración cancela CUALQUIER reserva por id (ej. "R-15"), tras confirmar. El sistema avisa al residente.',
    parametros: obj({ id: S('Id de la reserva, ej. "R-15".') }, ['id']),
    ejecutar: (a, c) => c.d.cancelarReserva({ telefono: c.telefono, id: a.id }),
  },
  {
    nombre: 'misReservas',
    roles: ['residente'],
    descripcion: 'Lista las reservas de la unidad de quien escribe.',
    parametros: obj({}),
    ejecutar: (a, c) => c.d.misReservas(c.telefono),
  },
  {
    nombre: 'registrarVisita',
    roles: ['residente'],
    descripcion: 'Anuncia una visita a la caseta (crea V-n y avisa a caseta). Solo tras confirmación del residente.',
    parametros: obj(PARAMS_VISITA, ['nombre', 'fecha', 'hora']),
    ejecutar: (a, c) => c.d.registrarVisita(argsVisita(a, c)),
  },
  {
    nombre: 'registrarVisita',
    roles: ['caseta', 'admin'],
    descripcion: 'Registra una visita esperada A NOMBRE DE UNA UNIDAD (crea V-n; avisa a caseta y al residente). Solo tras confirmación.',
    parametros: obj({ unidad: UNIDAD, ...PARAMS_VISITA }, ['unidad', 'nombre', 'fecha', 'hora']),
    ejecutar: (a, c) => c.d.registrarVisita(argsVisita(a, c)),
  },
  {
    nombre: 'anunciarPaquete',
    roles: ['residente'],
    descripcion: 'El residente avisa que llegará un paquete o delivery (crea P-n y avisa a caseta).',
    parametros: obj(
      { tipo: S('Tipo de envío.', { enum: ['paquete', 'delivery'] }), descripcion: S('Empresa o descripción, ej. "PedidosYa", "caja de DHL".') },
      ['tipo', 'descripcion']
    ),
    ejecutar: (a, c) => c.d.anunciarPaquete({ telefono: c.telefono, tipo: a.tipo, descripcion: a.descripcion }),
  },
  {
    nombre: 'registrarTecnico',
    roles: ['residente'],
    descripcion: 'Anuncia la visita de un técnico o servicio (crea T-n y avisa a caseta). Solo tras confirmación.',
    parametros: obj(
      {
        servicio: S('Empresa o servicio, ej. "Tigo", "plomero".'),
        motivo: S('Motivo, ej. "instalar internet".'),
        fecha: FECHA,
        desde: HORA('Inicio de la franja.'),
        hasta: HORA('Fin de la franja.'),
      },
      ['servicio', 'motivo', 'fecha', 'desde', 'hasta']
    ),
    ejecutar: (a, c) =>
      c.d.registrarTecnico({ telefono: c.telefono, servicio: a.servicio, motivo: a.motivo, fecha: a.fecha, desde: a.desde, hasta: a.hasta }),
  },
  {
    nombre: 'crearTicket',
    roles: ['residente'],
    descripcion: 'Registra un reclamo o pedido de mantenimiento (crea TK-n y avisa según ruteo). Solo tras confirmación.',
    parametros: obj(
      {
        categoria: S('Categoría.', { enum: ['mantenimiento', 'ruido', 'seguridad', 'limpieza', 'reclamo', 'otro'] }),
        descripcion: S('Descripción breve del problema y el lugar.'),
      },
      ['categoria', 'descripcion']
    ),
    ejecutar: (a, c) => c.d.crearTicket({ telefono: c.telefono, categoria: a.categoria, descripcion: a.descripcion }),
  },
  {
    nombre: 'misTickets',
    roles: ['residente'],
    descripcion: 'Lista los reclamos/tickets de la unidad de quien escribe y su estado.',
    parametros: obj({}),
    ejecutar: (a, c) => c.d.misTickets(c.telefono),
  },
  {
    nombre: 'consultarExpensas',
    roles: ['residente'],
    descripcion: 'Consulta el estado de expensas de la unidad de quien escribe: estado, saldo, meses pendientes y cómo pagar.',
    parametros: obj({}),
    ejecutar: (a, c) => c.d.consultarExpensas(c.telefono),
  },
  {
    nombre: 'consultarExpensas',
    roles: ['admin'],
    descripcion: 'Consulta las expensas de UNA unidad (estado, saldo, meses pendientes). Para ver todas las unidades usa estadoCuentas.',
    parametros: obj({ unidad: UNIDAD }, ['unidad']),
    ejecutar: (a, c) => c.d.consultarExpensas(c.telefono, a.unidad),
  },
  {
    nombre: 'registrarComprobante',
    roles: ['residente'],
    descripcion: 'Registra que el residente envió/indicó un comprobante de pago y lo reenvía al admin para validar. NO marca como pagado.',
    parametros: obj({ nota: S('Lo que dijo el residente sobre el pago (monto, fecha, medio).') }, ['nota']),
    ejecutar: (a, c) => c.d.registrarComprobante(c.telefono, a.nota),
  },
  {
    nombre: 'pedidoGuardia',
    roles: ['residente'],
    descripcion: 'Envía un pedido o favor a la caseta (taxi, abrir portón, avisar algo). Crea PG-n.',
    parametros: obj({ texto: S('El pedido, claro y corto.') }, ['texto']),
    ejecutar: (a, c) => c.d.pedidoGuardia({ telefono: c.telefono, texto: a.texto }),
  },
  {
    nombre: 'buscarFaq',
    roles: ['residente', 'caseta', 'admin', 'externo'],
    descripcion: 'Busca en las preguntas frecuentes y el reglamento del condominio. Úsala ante cualquier consulta de reglas u horarios.',
    parametros: obj({ pregunta: S('La pregunta o palabras clave.') }, ['pregunta']),
    ejecutar: (a, c) => c.d.buscarFaq(a.pregunta),
  },
  {
    nombre: 'derivar',
    roles: ['residente', 'caseta', 'externo'],
    descripcion:
      'ÚLTIMO RECURSO: deriva a una persona (caseta/admin/directiva según ruteo) con un resumen. Solo para emergencias (urgente=true, sin pedir confirmación), conflictos entre vecinos, quejas del personal, disputas de dinero, o si piden explícitamente hablar con una persona. La respuesta le llega a quien escribió por este mismo chat.',
    parametros: obj(
      {
        tema: S('Tema corto según ruteo, ej. "reglamento", "expensas", "conflictos", "emergencias", "seguridad", "otro".'),
        resumen: S('Resumen para el humano: quién, qué pasó y qué necesita, para que no tenga que volver a preguntar.'),
        urgente: { type: 'boolean', description: 'true solo en emergencias o seguridad en curso.' },
      },
      ['tema', 'resumen']
    ),
    ejecutar: (a, c) => c.d.derivar({ telefono: c.telefono, tema: a.tema, resumen: a.resumen, urgente: a.urgente === true }),
  },

  // ---------------- caseta ----------------
  {
    nombre: 'llegadaPaquete',
    roles: ['caseta'],
    descripcion: 'La caseta reporta que llegó un paquete para una unidad (crea P-n y avisa al residente).',
    parametros: obj(
      { unidad: S('Id exacto de la unidad según la configuración, ej. "Mz 3 - Casa 12".'), descripcion: S('Qué llegó, ej. "caja de Amazon".') },
      ['unidad', 'descripcion']
    ),
    ejecutar: (a, c) => c.d.llegadaPaquete({ unidad: a.unidad, descripcion: a.descripcion }),
  },
  {
    nombre: 'visitaNoAnunciada',
    roles: ['caseta'],
    descripcion: 'Hay alguien en caseta que no fue anunciado: pregunta al residente si autoriza el ingreso.',
    parametros: obj({ nombre: S('Nombre de quien llegó.'), unidad: S('Id exacto de la unidad, ej. "Mz 3 - Casa 12".') }, ['nombre', 'unidad']),
    ejecutar: (a, c) => c.d.visitaNoAnunciada({ nombre: a.nombre, unidad: a.unidad }),
  },
  {
    nombre: 'marcarVisita',
    roles: ['caseta'],
    descripcion: 'Actualiza el estado de una visita y avisa al residente.',
    parametros: obj({ id: S('Id de la visita, ej. "V-12".'), estado: S('Nuevo estado.', { enum: ['ingresó', 'no_llegó', 'rechazada'] }) }, ['id', 'estado']),
    ejecutar: (a, c) => c.d.marcarVisita(a.id, a.estado),
  },
  {
    nombre: 'marcarEntregado',
    roles: ['caseta'],
    descripcion: 'Marca un paquete como entregado al residente.',
    parametros: obj({ id: S('Id del paquete, ej. "P-3".') }, ['id']),
    ejecutar: (a, c) => c.d.marcarEntregado(a.id),
  },
  {
    nombre: 'marcarPedido',
    roles: ['caseta'],
    descripcion: 'Responde un pedido al guardia y avisa al residente.',
    parametros: obj({ id: S('Id del pedido, ej. "PG-2".'), estado: S('Resultado.', { enum: ['listo', 'no_posible'] }) }, ['id', 'estado']),
    ejecutar: (a, c) => c.d.marcarPedido(a.id, a.estado),
  },

  // ---------------- admin ----------------
  {
    nombre: 'aprobarReserva',
    roles: ['admin'],
    descripcion: 'Aprueba una reserva pendiente (avisa al residente).',
    parametros: obj({ id: S('Id de la reserva, ej. "R-15".') }, ['id']),
    ejecutar: (a, c) => c.d.aprobarReserva(a.id),
  },
  {
    nombre: 'rechazarReserva',
    roles: ['admin'],
    descripcion: 'Rechaza una reserva pendiente con un motivo (avisa al residente).',
    parametros: obj({ id: S('Id de la reserva.'), motivo: S('Motivo del rechazo.') }, ['id', 'motivo']),
    ejecutar: (a, c) => c.d.rechazarReserva(a.id, a.motivo),
  },
  {
    nombre: 'actualizarTicket',
    roles: ['admin'],
    descripcion: 'Cambia el estado de un ticket/reclamo (avisa al residente).',
    parametros: obj({ id: S('Id del ticket, ej. "TK-7".'), estado: S('Nuevo estado.', { enum: ['en_proceso', 'resuelto'] }) }, ['id', 'estado']),
    ejecutar: (a, c) => c.d.actualizarTicket(a.id, a.estado),
  },
  {
    nombre: 'enviarComunicado',
    roles: ['admin'],
    descripcion: 'Envía un comunicado a todos los residentes (o filtrado por manzano/torre). SOLO tras mostrar el texto y recibir un "sí".',
    parametros: obj({ texto: S('Texto final del comunicado.'), filtro: S('Opcional: manzano o torre, ej. "Mz 2".') }, ['texto']),
    ejecutar: (a, c) => c.d.enviarComunicado(a.filtro ? { texto: a.texto, filtro: a.filtro } : { texto: a.texto }),
  },
  {
    nombre: 'reservasDelDia',
    roles: ['admin', 'caseta'],
    descripcion: 'Lista las reservas de una fecha.',
    parametros: obj({ fecha: FECHA }, ['fecha']),
    ejecutar: (a, c) => c.d.reservasDelDia(a.fecha),
  },
  {
    nombre: 'resumenDia',
    roles: ['admin', 'caseta'],
    descripcion:
      'Resumen operativo de una fecha: reservas, visitas, técnicos, paquetes en caseta, reclamos y derivaciones abiertas. Úsala para "¿qué hay hoy/mañana?".',
    parametros: obj({ fecha: FECHA }, ['fecha']),
    ejecutar: (a, c) => llamarDominio(c, 'resumenDia', a.fecha),
  },
  {
    nombre: 'estadoCuentas',
    roles: ['admin'],
    descripcion: 'Estado de cuentas de expensas de TODO el condominio: unidades morosas (residente, saldo, meses), cuántas al día y total adeudado. Úsala para "¿quién debe?".',
    parametros: obj({}),
    ejecutar: (a, c) => llamarDominio(c, 'estadoCuentas', c.telefono),
  },
  {
    nombre: 'responderDerivacion',
    roles: ['admin'],
    descripcion:
      'Envía la respuesta de la administración a la persona que originó una derivación (D-n), por este mismo bot, y la marca como respondida. Muestra el texto y confirma antes si no es obvio.',
    parametros: obj({ id: S('Id de la derivación, ej. "D-3".'), texto: S('Respuesta para la persona, redactada en nombre de la administración.') }, ['id', 'texto']),
    ejecutar: (a, c) => llamarDominio(c, 'responderDerivacion', a.id, a.texto),
  },

  // ---------------- externo (número no registrado) ----------------
  {
    nombre: 'disponibilidadServicios',
    roles: ['externo'],
    descripcion: 'Franjas libres para que técnicos/proveedores externos ingresen al condominio (según el horario de servicios externos y lo ya agendado).',
    parametros: obj({ desde: S('Fecha inicial YYYY-MM-DD (opcional, por defecto hoy).'), dias: { type: 'integer', description: 'Cuántos días mirar (por defecto 5).' } }),
    ejecutar: (a, c) => {
      const p: any = {};
      if (a.desde) p.desde = a.desde;
      if (a.dias) p.dias = Number(a.dias);
      return llamarDominio(c, 'disponibilidadServicios', p);
    },
  },
  {
    nombre: 'agendarServicioExterno',
    roles: ['externo'],
    descripcion:
      'Agenda el ingreso de un técnico/proveedor externo en una franja libre (crea T-n, avisa a caseta; si es para todo el condominio envía un comunicado a los residentes, si es para una unidad avisa a ese residente). SOLO tras confirmar el resumen y con empresa y nombre del contacto.',
    parametros: obj(
      {
        empresa: S('Empresa, ej. "ELFEC", "SEMAPA", "Tigo".'),
        contacto: S('Nombre de la persona que vendrá / que escribe.'),
        motivo: S('Motivo, ej. "lectura de medidores de luz".'),
        fecha: FECHA,
        desde: HORA('Inicio de la franja.'),
        hasta: HORA('Fin de la franja.'),
        alcance: S('"condominio" si es para todo el condominio (ej. lectura de medidores) o el id EXACTO de la unidad.'),
      },
      ['empresa', 'contacto', 'motivo', 'fecha', 'desde', 'hasta', 'alcance']
    ),
    ejecutar: (a, c) =>
      llamarDominio(c, 'agendarServicioExterno', {
        telefono: c.telefono,
        empresa: a.empresa,
        contacto: a.contacto,
        motivo: a.motivo,
        fecha: a.fecha,
        desde: a.desde,
        hasta: a.hasta,
        alcance: a.alcance || 'condominio',
      }),
  },
  {
    nombre: 'visitaNoAnunciadaExterno',
    roles: ['externo'],
    descripcion:
      'Un repartidor/visitante externo está en la puerta (o por llegar) para una unidad: pregunta al residente si autoriza; cuando responda se avisa a la caseta y a quien escribe.',
    parametros: obj(
      { nombre: S('Nombre de quien llega (y empresa si es repartidor).'), unidad: UNIDAD, motivo: S('Motivo, ej. "pedido de PedidosYa".') },
      ['nombre', 'unidad', 'motivo']
    ),
    ejecutar: (a, c) => llamarDominio(c, 'visitaNoAnunciadaExterno', { telefono: c.telefono, nombre: a.nombre, unidad: a.unidad, motivo: a.motivo }),
  },
];

// directiva usa el set del admin; 'desconocido' (dominio anterior a v2) = externo
export const rolEfectivo = (rol: string) => (rol === 'directiva' ? 'admin' : rol === 'desconocido' ? 'externo' : rol);

/** Definiciones neutrales (sin `ejecutar`) para el rol: [{nombre, descripcion, parametros}] */
export function paraRol(rol: string) {
  const r = rolEfectivo(rol);
  return DEFINICIONES.filter((h) => h.roles.includes(r)).map(({ nombre, descripcion, parametros }) => ({ nombre, descripcion, parametros }));
}

/**
 * Ejecuta una herramienta. Nunca lanza: devuelve { ok, data } | { ok:false, error }.
 * ctx = { telefono, rol, d } (d = dominio atado al condominio)
 */
export async function ejecutar(nombre: string, args: any, ctx: any) {
  const r = rolEfectivo(ctx.rol);
  const h = DEFINICIONES.find((x) => x.nombre === nombre && x.roles.includes(r));
  if (!h) {
    return { ok: false, error: `Herramienta no disponible: ${nombre}` };
  }
  try {
    const limpio = { ...(args || {}) };
    delete limpio.telefono; // por si el modelo intenta elegirlo
    const res = await h.ejecutar(limpio, ctx);
    if (res && typeof res === 'object' && 'ok' in res) return res;
    return { ok: true, data: res };
  } catch (e: any) {
    return { ok: false, error: e.message || 'Error al ejecutar la acción.' };
  }
}

export { DEFINICIONES };
