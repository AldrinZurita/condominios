// Siembra db.json con datos de demo "vivos" para el panel: reservas de la semana, visitas,
// paquetes, técnicos, reclamos, pedidos, derivaciones y comunicados de muchas unidades.
// Los chats empiezan vacíos. Todo se calcula desde la fecha actual en America/La_Paz.
// Ojo: deja LIBRES los horarios que usa el guion de demo (docs/demo.md):
//   - Churrasquera 2: sábado 19:00-23:00 y domingo 12:00-17:00.
// Uso: `node data/seed.js` o require('./data/seed').sembrar()
const store = require('../src/store');
const u = require('../src/dominio/util');
const config = require('./condominio.demo.json');

// Próximo sábado estrictamente posterior a hoy (si hoy es sábado o domingo, el de la semana siguiente)
function proximoSabado(hoy) {
  const dow = u.diaSemana(hoy);
  const dias = dow === 6 ? 7 : (6 - dow + 7) % 7 || 7;
  return u.sumarDias(hoy, dias);
}

// Fecha + hora → ISO con el desfase de La Paz
const iso = (fecha, hora) => `${fecha}T${hora}:00-04:00`;

function sembrar() {
  const db = store.dbVacia();
  const hoy = u.hoy();
  const ayer = u.sumarDias(hoy, -1);
  const sab = proximoSabado(hoy);
  const dom = u.sumarDias(sab, 1);
  const ts = u.ahoraIso();

  // Quién vive dónde (titular de cada unidad)
  const porUnidad = {};
  for (const un of config.unidades) {
    const r = un.residentes.find((x) => x.rol === 'propietario') || un.residentes[0];
    porUnidad[un.id] = { unidad: un.id, residente: r.nombre, telefono: r.telefono };
  }
  const q = (unidad) => porUnidad[unidad];

  const nuevo = (prefijo) => { db.seq[prefijo] += 1; return `${prefijo}-${db.seq[prefijo]}`; };

  // ---------- Reservas ----------
  const reserva = (unidad, area, fecha, inicio, fin, invitados, creado, costo = 0, garantia = 0, estado = 'confirmada') => {
    db.reservas.push({ id: nuevo('R'), ...q(unidad), area, fecha, inicio, fin, invitados, estado, costo, garantia, creado_en: creado || ts });
  };
  // Lunes de esta semana (para llenar el calendario también hacia atrás)
  const dow = u.diaSemana(hoy) || 7; // 1=lun ... 7=dom
  const lun = u.sumarDias(hoy, 1 - dow);
  const dia = (n) => u.sumarDias(lun, n); // 0=lun ... 6=dom
  const pasado = (fecha) => fecha < hoy;
  const creadoAntes = (fecha) => iso(u.sumarDias(fecha, -3), '10:15');

  const lista = [
    ['Mz 4 - Casa 2', 'Cancha de fútbol', dia(0), '19:00', '20:00', 12],
    ['Mz 1 - Casa 8', 'Churrasquera 1', dia(1), '19:00', '23:00', 10],
    ['Mz 2 - Casa 1', 'Cancha de fútbol', dia(1), '18:00', '19:00', 14],
    ['Mz 3 - Casa 5', 'Cancha de fútbol', dia(2), '20:00', '21:00', 10],
    ['Mz 2 - Casa 10', 'Churrasquera 2', dia(2), '12:00', '17:00', 8],
    ['Mz 4 - Casa 9', 'Cancha de fútbol', dia(3), '18:00', '19:00', 16],
    ['Mz 1 - Casa 11', 'Churrasquera 1', dia(3), '19:00', '23:00', 18],
    ['Mz 3 - Casa 2', 'Cancha de fútbol', dia(4), '19:00', '20:00', 12],
    ['Mz 2 - Casa 4', 'Churrasquera 1', dia(4), '19:00', '23:00', 20],
    ['Mz 4 - Casa 6', 'Salón de eventos', dia(4), '19:00', '02:00', 45, 300, 500],
    ['Mz 3 - Casa 12', 'Churrasquera 1', sab, '19:00', '23:00', 15],
    ['Mz 1 - Casa 5', 'Churrasquera 1', sab, '12:00', '17:00', 12],
    ['Mz 2 - Casa 9', 'Churrasquera 2', sab, '12:00', '17:00', 10],
    ['Mz 4 - Casa 11', 'Cancha de fútbol', sab, '09:00', '10:00', 10],
    ['Mz 2 - Casa 2', 'Cancha de fútbol', sab, '10:00', '11:00', 12],
    ['Mz 1 - Casa 7', 'Cancha de fútbol', sab, '18:00', '19:00', 10],
    ['Mz 3 - Casa 9', 'Salón de eventos', sab, '19:00', '02:00', 55, 300, 500],
    ['Mz 3 - Casa 12', 'Salón de eventos', dom, '10:00', '18:00', 40, 300, 500],
    ['Mz 1 - Casa 2', 'Churrasquera 1', dom, '12:00', '17:00', 14],
    ['Mz 4 - Casa 4', 'Cancha de fútbol', dom, '08:00', '09:00', 10],
    ['Mz 3 - Casa 7', 'Cancha de fútbol', dom, '17:00', '18:00', 12],
    // Semana siguiente
    ['Mz 2 - Casa 6', 'Churrasquera 2', u.sumarDias(dom, 3), '19:00', '23:00', 9],
    ['Mz 4 - Casa 12', 'Cancha de fútbol', u.sumarDias(dom, 2), '19:00', '20:00', 12],
    ['Mz 1 - Casa 10', 'Salón de eventos', u.sumarDias(dom, 6), '19:00', '02:00', 50, 300, 500],
  ];
  for (const [unidad, area, fecha, ini, fin, inv, costo, gar] of lista) {
    // Las de días ya pasados de esta semana también se ven en el calendario
    reserva(unidad, area, fecha, ini, fin, inv, pasado(fecha) ? creadoAntes(fecha) : iso(ayer, '11:40'), costo || 0, gar || 0);
  }

  // ---------- Visitas ----------
  const visita = (unidad, nombre, fecha, hora, estado, extra = {}) => {
    db.visitas.push({
      id: nuevo('V'), ...q(unidad), nombre_visita: nombre, ci: null, placa: null, fecha, hora_aprox: hora,
      tipo: 'unica', recurrente: null, estado, creado_en: iso(fecha <= hoy ? fecha : hoy, '08:05'), ...extra,
    });
  };
  visita('Mz 2 - Casa 3', 'Rosa Mamani (empleada doméstica)', hoy, '07:30', 'ingresó', { tipo: 'recurrente', recurrente: { dias: 'Lun-Vie', hasta: u.sumarDias(hoy, 60) } });
  visita('Mz 4 - Casa 8', 'Juana Quispe (niñera)', hoy, '08:00', 'ingresó', { tipo: 'recurrente', recurrente: { dias: 'Lun-Sáb', hasta: u.sumarDias(hoy, 90) } });
  visita('Mz 1 - Casa 6', 'Prof. Daniel Ortiz (clases de piano)', hoy, '15:00', 'ingresó');
  visita('Mz 3 - Casa 4', 'Familia Gutiérrez (4 personas)', hoy, '12:30', 'ingresó', { placa: '3456-LKD' });
  visita('Mz 2 - Casa 11', 'Mario Fernández', hoy, '10:00', 'no_llegó');
  visita('Mz 3 - Casa 12', 'Ana Torrico', hoy, '17:00', 'esperada', { placa: '2345-KTR' });
  visita('Mz 4 - Casa 3', 'Grupo de estudio (5 personas)', hoy, '18:30', 'esperada');
  visita('Mz 1 - Casa 9', 'Sofía Rivero', hoy, '19:00', 'esperada', { placa: '5821-PRS' });
  visita('Mz 2 - Casa 5', 'Mudanza Transportes El Rápido', u.sumarDias(hoy, 1), '09:00', 'esperada', { placa: '1990-TRX' });
  visita('Mz 4 - Casa 10', 'Carlos Méndez', u.sumarDias(hoy, 1), '16:00', 'esperada');
  visita('Mz 1 - Casa 4', 'Abuela Teresa', ayer, '11:00', 'ingresó');
  visita('Mz 3 - Casa 8', 'Repartidor Farmacorp', ayer, '20:15', 'ingresó');

  // ---------- Paquetes y deliveries ----------
  const paquete = (unidad, tipo, descripcion, estado, llegada) => {
    db.paquetes.push({
      id: nuevo('P'), ...q(unidad), tipo, descripcion, estado, quien_recibe: 'caseta',
      creado_en: llegada, llegada_en: llegada, ...(estado === 'entregado' ? { entregado_en: llegada } : {}),
    });
  };
  paquete('Mz 1 - Casa 3', 'paquete', 'Caja de Mercado Libre', 'en_caseta', iso(hoy, '10:20'));
  paquete('Mz 2 - Casa 8', 'paquete', 'Sobre de DHL', 'en_caseta', iso(hoy, '11:05'));
  paquete('Mz 4 - Casa 1', 'paquete', 'Caja de Amazon (grande)', 'en_caseta', iso(ayer, '16:40'));
  paquete('Mz 3 - Casa 6', 'paquete', 'Encomienda Trans Copacabana', 'en_caseta', iso(u.sumarDias(hoy, -3), '09:30'));
  paquete('Mz 1 - Casa 12', 'paquete', 'Bolsa de Hipermaxi', 'en_caseta', iso(hoy, '13:15'));
  paquete('Mz 2 - Casa 12', 'delivery', 'PedidosYa · pizza', 'entregado', iso(hoy, '13:40'));
  paquete('Mz 4 - Casa 7', 'delivery', 'Yaigo · farmacia', 'entregado', iso(hoy, '12:10'));
  paquete('Mz 3 - Casa 1', 'paquete', 'Caja de Shein', 'entregado', iso(ayer, '15:00'));
  paquete('Mz 1 - Casa 1', 'delivery', 'PedidosYa · pollo', 'entregado', iso(ayer, '21:05'));
  paquete('Mz 2 - Casa 5', 'paquete', 'Documentos notariales', 'entregado', iso(ayer, '10:00'));

  // ---------- Técnicos y servicios ----------
  const tecnico = (unidad, servicio, motivo, fecha, desde, hasta, estado, extra = {}) => {
    const base = unidad ? q(unidad) : { unidad: 'Todo el condominio', residente: null, telefono: null };
    db.tecnicos.push({
      id: nuevo('T'), ...base, servicio, motivo, fecha, desde, hasta, franja: `${desde}–${hasta}`, estado,
      creado_en: iso(fecha <= hoy ? fecha : hoy, '08:30'), ...extra,
    });
  };
  tecnico('Mz 2 - Casa 9', 'Tigo', 'Instalación de internet fibra', hoy, '09:00', '12:00', 'ingresó');
  tecnico('Mz 4 - Casa 5', 'Plomero particular', 'Cambio de calefón', hoy, '14:00', '17:00', 'esperado');
  tecnico(null, 'Fumigaciones Cochabamba', 'Fumigación de áreas verdes', u.sumarDias(hoy, 2), '08:00', '09:00', 'esperado', { empresa: 'Fumigaciones Cochabamba', alcance: 'condominio', origen: 'externo' });
  tecnico('Mz 1 - Casa 10', 'Entel', 'Revisión de línea fija', u.sumarDias(hoy, 1), '10:00', '12:00', 'esperado');
  tecnico('Mz 3 - Casa 3', 'YPFB Redes de Gas', 'Revisión de medidor de gas', ayer, '15:00', '16:00', 'ingresó');

  // ---------- Reclamos y mantenimiento ----------
  const ticket = (unidad, categoria, descripcion, estado, cuando) => {
    db.tickets.push({ id: nuevo('TK'), ...q(unidad), categoria, descripcion, foto: null, estado, asignado_a: 'admin', creado_en: cuando });
  };
  ticket('Mz 2 - Casa 4', 'mantenimiento', 'Luminaria quemada en el pasaje del Manzano 2', 'en_proceso', iso(u.sumarDias(hoy, -2), '20:10'));
  ticket('Mz 3 - Casa 10', 'mantenimiento', 'Fuga de agua en el riego del área verde junto al parque infantil', 'abierto', iso(hoy, '07:50'));
  ticket('Mz 1 - Casa 6', 'ruido', 'Música alta después de las 23:00 en el Manzano 1 (viernes)', 'resuelto', iso(u.sumarDias(hoy, -5), '23:40'));
  ticket('Mz 4 - Casa 2', 'mantenimiento', 'El portón eléctrico de la entrada se traba al cerrar', 'en_proceso', iso(ayer, '08:20'));
  ticket('Mz 2 - Casa 11', 'limpieza', 'La piscina tiene hojas y el agua está turbia', 'abierto', iso(hoy, '09:35'));
  ticket('Mz 3 - Casa 5', 'seguridad', 'Perro suelto sin correa en el área de juegos', 'resuelto', iso(u.sumarDias(hoy, -4), '17:15'));
  ticket('Mz 1 - Casa 11', 'mantenimiento', 'Bache en la calle interna frente a la Casa 11', 'abierto', iso(ayer, '18:00'));

  // ---------- Pedidos a la caseta ----------
  const pedido = (unidad, texto, estado, cuando) => {
    db.pedidos.push({ id: nuevo('PG'), ...q(unidad), texto, estado, creado_en: cuando });
  };
  pedido('Mz 4 - Casa 9', 'Pedir un radio taxi para las 7:30 al aeropuerto', 'listo', iso(hoy, '06:55'));
  pedido('Mz 2 - Casa 1', 'Recibir la llave que dejará mi hermana', 'listo', iso(ayer, '14:00'));
  pedido('Mz 1 - Casa 8', 'Avisar al auto blanco del frente que dejó las luces prendidas', 'listo', iso(hoy, '11:30'));
  pedido('Mz 3 - Casa 4', 'Abrir el portón a las 22:00 para la salida de invitados', 'pendiente', iso(hoy, '18:40'));

  // ---------- Derivaciones (último recurso) ----------
  const deriv = (unidad, tema, resumen, estado, cuando, respuesta) => {
    db.derivaciones.push({
      id: nuevo('D'), ...q(unidad), rol_origen: 'residente', tema, rol_destino: 'admin', motivo: tema,
      resumen_conversacion: resumen, urgente: false, fuera_de_horario: false, estado, creado_en: cuando,
      ...(respuesta ? { respuesta, respondida_en: cuando } : {}),
    });
  };
  deriv('Mz 2 - Casa 10', 'conflictos', 'Discusión con el vecino de la Casa 11 por el uso del parqueo de visitas.', 'respondida', iso(u.sumarDias(hoy, -2), '10:05'), 'Hablaremos con ambos vecinos esta semana y recordaremos la regla de parqueo de visitas.');
  deriv('Mz 4 - Casa 12', 'cobros', 'Dice que pagó noviembre pero le figura deuda. Adjuntó comprobante.', 'respondida', iso(ayer, '09:20'), 'Validado, era un error de registro. Ya figura al día.');
  deriv('Mz 1 - Casa 4', 'otro', 'Quiere hablar con la administración sobre la ampliación de su garaje.', 'en_cola', iso(hoy, '16:45'));

  // ---------- Comunicados ----------
  const residentes = config.unidades.reduce((n, x) => n + x.residentes.length, 0);
  const comunicado = (texto, cuando) => {
    db.comunicados.push({ id: nuevo('C'), texto, filtro: null, destinatarios: residentes, creado_en: cuando });
  };
  comunicado('Recordatorio: las expensas de diciembre vencen el día 10. Pueden pagar por QR o transferencia.', iso(u.sumarDias(hoy, -6), '09:00'));
  comunicado('Corte de agua programado el jueves de 09:00 a 12:00 por limpieza del tanque.', iso(u.sumarDias(hoy, -4), '18:30'));
  comunicado('Convocatoria a asamblea ordinaria de copropietarios: sábado 13 a las 10:00 en el Salón de eventos.', iso(u.sumarDias(hoy, -2), '12:00'));
  comunicado(`Fumigación de áreas verdes el ${u.sumarDias(hoy, 2)} de 08:00 a 09:00. Mantengan a sus mascotas dentro.`, iso(hoy, '10:00'));

  store.guardar(db);
  return db;
}

if (require.main === module) {
  const db = sembrar();
  console.log(`db.json sembrado en ${store.RUTA_DB}: ${db.reservas.length} reservas, ${db.visitas.length} visitas, ${db.paquetes.length} paquetes, ${db.tickets.length} reclamos.`);
}

module.exports = { sembrar, proximoSabado };
