// Pruebas del dominio contra PostgreSQL real (las mismas del MVP, ahora asíncronas).
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as u from '../src/util.ts';
import { prepararDemo, TEL } from './ayuda.ts';

const { CARLA, JORGE, LUCIA, CASETA, ADMIN, DIRECTIVA, ELFEC, DESCONOCIDO, PEDIDOSYA } = TEL;
const FECHA = u.sumarDias(u.hoy(), 10);   // fecha lejana para cumplir la anticipación mínima
const configDemo = JSON.parse(fs.readFileSync(new URL('../demo-mvp/data/condominio.demo.json', import.meta.url), 'utf8'));

let T: Awaited<ReturnType<typeof prepararDemo>>;
let d: any;
const salidas = (tel: string) => T.salidas(tel);
before(async () => { T = await prepararDemo(); d = T.d; });
beforeEach(() => T.reiniciar());
after(() => T.cerrar());

test('identificar reconoce roles', async () => {
  assert.equal((await d.identificar(CARLA)).rol, 'residente');
  assert.equal((await d.identificar(CARLA)).unidad, 'Mz 1 - Casa 3');
  assert.equal((await d.identificar(CASETA)).rol, 'caseta');
  assert.equal((await d.identificar(ADMIN)).rol, 'admin');
  assert.equal((await d.identificar(DIRECTIVA)).rol, 'directiva');
  // v2: número no registrado → externo
  assert.deepEqual(await d.identificar('+59199999999'), { rol: 'externo', nombre: null, unidad: null });
});

test('reserva automática queda confirmada y avisa a caseta', async () => {
  const r = await d.crearReserva({ telefono: CARLA, area: 'Churrasquera 1', fecha: FECHA, inicio: '19:00', fin: '23:00', invitados: 15 });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data.id, 'R-1');
  assert.equal(r.data.estado, 'confirmada');
  assert.ok((await salidas(CASETA)).some((m) => m.texto.includes('R-1')));
});

test('no permite reservas solapadas', async () => {
  assert.equal((await d.crearReserva({ telefono: CARLA, area: 'Churrasquera 1', fecha: FECHA, inicio: '19:00', invitados: 5 })).ok, true);
  const r = await d.crearReserva({ telefono: LUCIA, area: 'Churrasquera 1', fecha: FECHA, inicio: '19:00', fin: '23:00', invitados: 5 });
  assert.equal(r.ok, false);
  assert.match(r.error, /ocupada/);
  const disp = await d.disponibilidad({ area: 'Churrasquera 1', fecha: FECHA });
  assert.equal(disp.ok, true);
  assert.deepEqual(disp.data.bloques.map((b: any) => b.libre), [true, false]);
  // La otra churrasquera sigue libre
  assert.equal((await d.crearReserva({ telefono: LUCIA, area: 'Churrasquera 2', fecha: FECHA, inicio: '19:00', invitados: 5 })).ok, true);
});

test('respeta el máximo de invitados', async () => {
  const r = await d.crearReserva({ telefono: CARLA, area: 'Churrasquera 2', fecha: FECHA, inicio: '12:00', fin: '17:00', invitados: 25 });
  assert.equal(r.ok, false);
  assert.match(r.error, /máximo 20/);
});

test('v2: todas las áreas reservables son de aprobación automática', async () => {
  for (const a of (await d.getConfig()).areas.filter((x: any) => x.reservable)) assert.equal(a.aprobacion, 'automatica', a.nombre);
  const r = await d.crearReserva({ telefono: LUCIA, area: 'Salón de eventos', fecha: FECHA, inicio: '10:00', fin: '18:00', invitados: 40 });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data.estado, 'confirmada');
});

test('área con aprobación del admin (opción soportada) queda pendiente; aprobar avisa al residente', async (t) => {
  const salon = (await d.getConfig()).areas.find((a: any) => a.nombre === 'Salón de eventos');
  salon.aprobacion = 'admin';
  t.after(() => { salon.aprobacion = 'automatica'; });
  const r = await d.crearReserva({ telefono: LUCIA, area: 'Salón de eventos', fecha: FECHA, inicio: '10:00', fin: '18:00', invitados: 40 });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data.estado, 'pendiente');
  assert.ok((await salidas(ADMIN)).some((m) => m.texto.includes(`aprobar ${r.data.id}`)));
  const a = await d.aprobarReserva(r.data.id);
  assert.equal(a.ok, true);
  assert.equal(a.data.estado, 'confirmada');
  assert.ok((await salidas(LUCIA)).some((m) => m.texto.includes('aprobada')));
  // aprobar dos veces no es posible
  assert.equal((await d.aprobarReserva(r.data.id)).ok, false);
});

test('bloqueo por mora y anticipación mínima', async () => {
  const mora = await d.crearReserva({ telefono: JORGE, area: 'Churrasquera 1', fecha: FECHA, inicio: '12:00', invitados: 5 });
  assert.equal(mora.ok, false);
  assert.match(mora.error, /expensas/);
  const pronto = await d.crearReserva({ telefono: CARLA, area: 'Salón de eventos', fecha: u.hoy(), inicio: '19:00', invitados: 5 });
  assert.equal(pronto.ok, false);
});

test('límite mensual por unidad', async () => {
  // Churrasquera 1: máximo 2 reservas por unidad al mes
  const dias = [10, 11, 12].map((n) => u.sumarDias(u.hoy(), n)).filter((f, _, a) => f.slice(0, 7) === a[0].slice(0, 7));
  if (dias.length < 3) return;   // el mes cambia en medio de las fechas de prueba
  assert.equal((await d.crearReserva({ telefono: CARLA, area: 'Churrasquera 1', fecha: dias[0], inicio: '12:00', invitados: 2 })).ok, true);
  assert.equal((await d.crearReserva({ telefono: CARLA, area: 'Churrasquera 1', fecha: dias[1], inicio: '12:00', invitados: 2 })).ok, true);
  const tercera = await d.crearReserva({ telefono: CARLA, area: 'Churrasquera 1', fecha: dias[2], inicio: '12:00', invitados: 2 });
  assert.equal(tercera.ok, false);
  assert.match(tercera.error, /máximo 2/);
});

test('derivación usa el ruteo: expensas → admin, emergencia → caseta', async () => {
  const r1 = await d.derivar({ telefono: CARLA, tema: 'expensas', resumen: 'Pregunta por un cobro duplicado' });
  assert.equal(r1.ok, true);
  assert.equal(r1.data.id, 'D-1');
  assert.equal(r1.data.contacto.telefono, ADMIN);
  assert.equal(typeof r1.data.fuera_de_horario, 'boolean');
  assert.ok((await salidas(ADMIN)).some((m) => m.texto.includes('D-1') && m.texto.includes('Mz 1 - Casa 3')));

  const r2 = await d.derivar({ telefono: CARLA, tema: 'emergencia', resumen: 'Olor a gas', urgente: true });
  assert.equal(r2.data.contacto.telefono, CASETA);
  assert.equal(r2.data.fuera_de_horario, false);
  assert.ok((await salidas(CASETA)).some((m) => m.texto.includes('D-2')));
});

test('visita avisa a caseta y marcar ingreso avisa al residente', async () => {
  const v = await d.registrarVisita({ telefono: CARLA, nombre: 'Juan Pérez', hora: '16:00', placa: '1234-ABC' });
  assert.equal(v.ok, true, v.error);
  assert.ok((await salidas(CASETA)).some((m) => m.texto.includes('ingresó V-1') && m.texto.includes('1234-ABC')));
  assert.equal((await d.marcarVisita('V-1', 'ingresó')).ok, true);
  assert.ok((await salidas(CARLA)).some((m) => m.texto.includes('ingresó')));
  assert.equal((await d.resumenDia(u.hoy())).data.visitas[0].estado, 'ingresó');
});

test('paquete: anunciar, llegada y entrega (solo una vez)', async () => {
  const p = await d.anunciarPaquete({ telefono: CARLA, tipo: 'paquete', descripcion: 'Caja de Amazon' });
  assert.equal(p.data.id, 'P-1');
  const ll = await d.llegadaPaquete({ unidad: 'Mz 1 - Casa 3', descripcion: 'caja' });
  assert.equal(ll.data.id, 'P-1');
  assert.equal(ll.data.estado, 'en_caseta');
  assert.ok((await salidas(CARLA)).some((m) => m.texto.includes('Llegó tu paquete')));
  assert.equal((await d.marcarEntregado('P-1')).ok, true);
  assert.equal((await d.marcarEntregado('P-1')).ok, false);
});

test('reclamo, pedido y comprobante crean sus registros y avisan según el ruteo', async () => {
  const t = await d.crearTicket({ telefono: CARLA, categoria: 'ruido', descripcion: 'Música fuerte en la casa 4' });
  assert.equal(t.data.id, 'TK-1');
  assert.ok((await salidas(CASETA)).some((m) => m.texto.includes('TK-1')));
  assert.ok((await salidas(ADMIN)).some((m) => m.texto.startsWith('(copia)')));   // seguridad/ruido: copia al admin
  assert.equal((await d.actualizarTicket('TK-1', 'resuelto')).data.estado, 'resuelto');
  const p = await d.pedidoGuardia({ telefono: CARLA, texto: 'Un taxi a las 7' });
  assert.equal(p.data.id, 'PG-1');
  assert.equal((await d.marcarPedido('PG-1', 'no posible')).data.estado, 'no_posible');
  const c = await d.registrarComprobante(CARLA, 'Pagué Bs 350 por QR');
  assert.equal(c.ok, true);
  assert.equal(c.data.id, 'D-1');
});

test('buscarFaq encuentra mascotas', async () => {
  const r = await d.buscarFaq('¿puedo tener mascotas?');
  assert.ok(r.length > 0);
  assert.match(r[0].r, /correa/);
});

// ---------------------------------------------------------------- enfoque v2

// Próximo día hábil (Lun-Vie) desde mañana
function proximoHabil(desdeDias = 1) {
  let f = u.sumarDias(u.hoy(), desdeDias);
  while ([0, 6].includes(u.diaSemana(f))) f = u.sumarDias(f, 1);
  return f;
}

test('v2: externo identificado por demo.externos', async () => {
  assert.deepEqual(await d.identificar(ELFEC), { rol: 'externo', nombre: 'Técnico ELFEC', unidad: null });
  assert.equal((await d.identificar(DESCONOCIDO)).rol, 'externo');
  assert.equal((await d.identificar(DESCONOCIDO)).nombre, null);
});

test('v2: caseta reserva a nombre de una unidad y se avisa al residente titular', async () => {
  const sinUnidad = await d.crearReserva({ telefono: CASETA, area: 'Churrasquera 2', fecha: FECHA, inicio: '19:00', invitados: 10 });
  assert.equal(sinUnidad.ok, false);
  assert.match(sinUnidad.error, /unidad/);

  const r = await d.crearReserva({ telefono: CASETA, unidad: 'Mz 3 - Casa 12', area: 'Churrasquera 2', fecha: FECHA, inicio: '19:00', invitados: 10 });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data.unidad, 'Mz 3 - Casa 12');
  assert.equal(r.data.residente, 'Lucía Fernández');
  assert.equal(r.data.telefono, LUCIA);
  assert.equal(r.data.estado, 'confirmada');
  assert.equal(r.data.creada_por.rol, 'caseta');
  assert.ok((await salidas(LUCIA)).some((m) => m.texto.includes('Caseta reservó a tu nombre') && m.texto.includes(r.data.id)));
  // Las reglas siguen aplicando: mora de la unidad
  const mora = await d.crearReserva({ telefono: ADMIN, unidad: 'Mz 2 - Casa 7', area: 'Churrasquera 1', fecha: FECHA, inicio: '12:00', invitados: 5 });
  assert.equal(mora.ok, false);
  assert.match(mora.error, /expensas/);
  // Admin puede cancelar cualquier reserva y se avisa al residente
  const c = await d.cancelarReserva({ telefono: ADMIN, id: r.data.id });
  assert.equal(c.ok, true, c.error);
  assert.ok((await salidas(LUCIA)).some((m) => m.texto.includes('canceló tu reserva')));
  // Un residente no puede cancelar reservas de otra unidad
  const r2 = await d.crearReserva({ telefono: LUCIA, area: 'Churrasquera 1', fecha: FECHA, inicio: '12:00', invitados: 5 });
  assert.equal((await d.cancelarReserva({ telefono: CARLA, id: r2.data.id })).ok, false);
});

test('v2: disponibilidadServicios lista franjas hábiles y agendar ocupa la franja', async () => {
  const f = proximoHabil(1);
  const disp = await d.disponibilidadServicios({ desde: f, dias: 2 });
  assert.equal(disp.ok, true, disp.error);
  const delDia = disp.data.franjas.filter((x: any) => x.fecha === f);
  // 09-12 (3 franjas) + 14:30-17:30 (3 franjas) de 60 min
  assert.deepEqual(delDia.map((x: any) => x.desde), ['09:00', '10:00', '11:00', '14:30', '15:30', '16:30']);
  assert.ok(delDia.every((x: any) => x.libre));
  assert.ok(disp.data.franjas.every((x: any) => ![0, 6].includes(u.diaSemana(x.fecha))));
  assert.equal(new Set(disp.data.franjas.map((x: any) => x.fecha)).size, 2);

  // Fuera de horario
  const fuera = await d.agendarServicioExterno({ telefono: ELFEC, empresa: 'ELFEC', contacto: 'Juan Quispe', motivo: 'lectura de medidores', fecha: f, desde: '13:00', alcance: 'condominio' });
  assert.equal(fuera.ok, false);
  assert.match(fuera.error, /horario/);

  const t = await d.agendarServicioExterno({ telefono: ELFEC, empresa: 'ELFEC', contacto: 'Juan Quispe', motivo: 'lectura de medidores', fecha: f, desde: '09:00', alcance: 'condominio' });
  assert.equal(t.ok, true, t.error);
  assert.equal(t.data.id, 'T-1');
  assert.equal(t.data.hasta, '10:00');
  assert.equal(t.data.alcance, 'condominio');
  // Caseta avisada
  assert.ok((await salidas(CASETA)).some((m) => m.texto.includes('T-1') && m.texto.includes('ELFEC')));
  // Comunicado automático a todos los residentes
  for (const tel of [CARLA, JORGE, LUCIA]) {
    assert.ok((await salidas(tel)).some((m) => m.texto.startsWith('📢') && m.texto.includes('ELFEC') && m.texto.includes('09:00-10:00')), tel);
  }
  assert.equal((await T.pool.query('SELECT count(*)::int n FROM comunicados')).rows[0].n, 1);
  assert.equal(t.data.comunicado, 'C-1');

  // La franja queda ocupada
  const disp2 = await d.disponibilidadServicios({ desde: f, dias: 1 });
  assert.equal(disp2.data.franjas.find((x: any) => x.desde === '09:00').libre, false);
  assert.equal(disp2.data.franjas.find((x: any) => x.desde === '10:00').libre, true);
  const choque = await d.agendarServicioExterno({ telefono: DESCONOCIDO, empresa: 'SEMAPA', contacto: 'Rosa', motivo: 'lectura', fecha: f, desde: '09:00', alcance: 'condominio' });
  assert.equal(choque.ok, false);
  assert.match(choque.error, /ocupada/);
});

test('v2: agendar servicio para una unidad avisa a ese residente (sin comunicado)', async () => {
  const f = proximoHabil(1);
  const t = await d.agendarServicioExterno({ telefono: DESCONOCIDO, empresa: 'Tigo', contacto: 'Mario', motivo: 'instalación de internet', fecha: f, desde: '14:30', alcance: 'Mz 1 - Casa 3' });
  assert.equal(t.ok, true, t.error);
  assert.equal(t.data.unidad, 'Mz 1 - Casa 3');
  assert.ok((await salidas(CARLA)).some((m) => m.texto.includes('Tigo') && m.texto.includes(t.data.id)));
  assert.equal((await salidas(LUCIA)).length, 0);
  assert.equal((await T.pool.query('SELECT count(*)::int n FROM comunicados')).rows[0].n, 0);
  assert.ok((await salidas(CASETA)).some((m) => m.texto.includes(t.data.id)));
});

test('v2: estadoCuentas y consultarExpensas por unidad (admin/directiva)', async () => {
  const e = await d.estadoCuentas();
  assert.equal(e.ok, true);
  const unidades = configDemo.unidades;
  const enMora = unidades.filter((x: any) => x.expensas.estado === 'en_mora');
  assert.equal(e.data.morosos.length, enMora.length);
  assert.ok(e.data.morosos.some((m: any) => m.unidad === 'Mz 2 - Casa 7' && m.saldo === 700 && m.meses === 2));
  assert.equal(e.data.al_dia, unidades.length - enMora.length);
  assert.equal(e.data.total_adeudado, enMora.reduce((a: number, x: any) => a + x.expensas.saldo, 0));
  assert.equal((await d.estadoCuentas(DIRECTIVA)).ok, true);
  assert.equal((await d.estadoCuentas(CARLA)).ok, false);

  const c = await d.consultarExpensas(ADMIN, 'Mz 2 - Casa 7');
  assert.equal(c.ok, true, c.error);
  assert.equal(c.data.unidad, 'Mz 2 - Casa 7');
  assert.equal(c.data.saldo, 700);
  // Residente: siempre su unidad, ignora `unidad`
  assert.equal((await d.consultarExpensas(CARLA, 'Mz 2 - Casa 7')).data.unidad, 'Mz 1 - Casa 3');
});

test('v2: derivar pide responder por el bot y responderDerivacion contesta al original', async () => {
  const r = await d.derivar({ telefono: CARLA, tema: 'conflicto con vecino', resumen: 'El perro del vecino ladra toda la noche' });
  assert.equal(r.ok, true);
  const aviso = (await salidas(ADMIN)).find((m) => m.texto.includes(r.data.id))!;
  assert.match(aviso.texto, new RegExp(`Responde "responder ${r.data.id} tu respuesta" y se lo paso\\.$`));

  const resp = await d.responderDerivacion(r.data.id, 'Hablaré con el vecino hoy mismo.');
  assert.equal(resp.ok, true, resp.error);
  assert.equal(resp.data.estado, 'respondida');
  assert.ok((await salidas(CARLA)).some((m) => m.texto === `💬 Respuesta de la administración (${r.data.id}): Hablaré con el vecino hoy mismo.`));
  assert.equal((await d.responderDerivacion('D-99', 'x')).ok, false);
  assert.equal((await d.responderDerivacion(r.data.id, '  ')).ok, false);

  // Externo también puede derivar
  const rx = await d.derivar({ telefono: ELFEC, tema: 'otro', resumen: 'Pregunta por un cobro' });
  assert.ok((await salidas(ADMIN)).some((m) => m.texto.includes(rx.data.id) && m.texto.includes('Técnico ELFEC')));
  // ...y se le puede responder aunque no esté registrado
  assert.equal((await d.responderDerivacion(rx.data.id, 'Te llamamos')).ok, true);
  assert.ok((await salidas(ELFEC)).some((m) => m.texto.includes('Te llamamos')));
});

test('v2: visita no anunciada iniciada por un externo avisa a caseta y al externo', async () => {
  const v = await d.visitaNoAnunciadaExterno({ telefono: PEDIDOSYA, nombre: 'Repartidor PedidosYa', unidad: 'Mz 3 - Casa 12', motivo: 'pedido de comida' });
  assert.equal(v.ok, true, v.error);
  assert.equal(v.data.residente, undefined); // no expone datos del residente
  assert.ok((await salidas(LUCIA)).some((m) => m.texto.includes('¿Autorizas') && m.texto.includes(v.data.id)));
  const a = await d.responderAutorizacion(LUCIA, 'sí');
  assert.equal(a.ok, true, a.error);
  assert.ok((await salidas(CASETA)).some((m) => m.texto.includes('AUTORIZA') && m.texto.includes(v.data.id)));
  assert.ok((await salidas(PEDIDOSYA)).some((m) => m.texto.includes('autorizado') && m.texto.includes(v.data.id)));
  // ya no queda autorización pendiente
  assert.equal((await d.responderAutorizacion(LUCIA, 'sí')).ok, false);
});

test('v2: resumenDia agrupa lo del día y lo pendiente', async () => {
  const r = await d.crearReserva({ telefono: CARLA, area: 'Churrasquera 1', fecha: FECHA, inicio: '19:00', invitados: 5 });
  assert.equal(r.ok, true, r.error);
  await d.derivar({ telefono: CARLA, tema: 'otro', resumen: 'x' });
  const res = await d.resumenDia(FECHA);
  assert.equal(res.ok, true);
  assert.deepEqual(Object.keys(res.data).sort(), ['derivaciones_abiertas', 'fecha', 'paquetes_en_caseta', 'reservas', 'tecnicos', 'tickets_abiertos', 'visitas']);
  assert.equal(res.data.reservas.length, 1);
  assert.equal(res.data.derivaciones_abiertas.length, 1);
  assert.equal((await d.resumenDia('mañana')).ok, false);
});

test('v2: caseta registra una visita a nombre de una unidad', async () => {
  assert.equal((await d.registrarVisita({ telefono: CASETA, nombre: 'Pedro' })).ok, false);
  const v = await d.registrarVisita({ telefono: CASETA, unidad: 'Mz 3 - Casa 12', nombre: 'Pedro Rocha', hora: '18:00' });
  assert.equal(v.ok, true, v.error);
  assert.equal(v.data.unidad, 'Mz 3 - Casa 12');
  assert.equal(v.data.telefono, LUCIA);
  assert.ok((await salidas(LUCIA)).some((m) => m.texto.includes('Caseta registró a tu nombre') && m.texto.includes(v.data.id)));
  assert.ok((await salidas(CASETA)).some((m) => m.texto.includes(`ingresó ${v.data.id}`)));
});
