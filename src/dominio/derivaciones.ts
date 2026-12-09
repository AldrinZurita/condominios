// Derivación a un humano según la tabla de ruteo
import type { Ctx } from '../contexto.ts';
import * as u from '../util.ts';
import { avisarRol, buscarPorCodigo, destinoDe, identificar } from './base.ts';

// Tema libre → clave de ruteo
function claveDeTema(ctx: Ctx, tema: any, urgente: any) {
  const t = u.normalizar(tema);
  const ruteo = ctx.cfg.ruteo || {};
  if (/emergencia|incendio|robo|herid|gas|fuego|asalto/.test(t)) return 'emergencias';
  if (urgente) return 'emergencias';
  if (ruteo[t]) return t;
  if (/segur|acceso|porton|puerta/.test(t)) return 'seguridad';
  if (/visita/.test(t)) return 'visitas';
  if (/paquete|delivery|encomienda/.test(t)) return 'paquetes';
  if (/tecnico/.test(t)) return 'tecnicos';
  if (/expensa|cobro|pago|deuda|mora/.test(t)) return 'expensas';
  if (/manten|arreglo|fuga|luz|agua/.test(t)) return ctx.cfg.contactos.mantenimiento ? 'mantenimiento' : 'reclamos';
  if (/reclamo|queja/.test(t)) return 'reclamos';
  if (/reserva/.test(t)) return 'reservas_aprobacion';
  if (/reglamento|norma/.test(t)) return 'reglamento';
  if (/conflicto|vecino|personal/.test(t)) return 'conflictos';
  if (/asamblea|directiva/.test(t)) return 'asamblea';
  return 'otro';
}

// Inserta la derivación (también la usa el comprobante de pago) y la devuelve con la forma del MVP
export async function crearDerivacion(ctx: Ctx, d: any) {
  const { rows } = await ctx.c.query(
    `INSERT INTO derivaciones (condominio_id, codigo, unidad_id, persona_id, telefono, nombre_contacto, rol_origen, tema, rol_destino, motivo,
                               resumen_conversacion, urgente, fuera_de_horario, estado)
     VALUES (app_condominio(), siguiente_codigo('D'), (SELECT id FROM unidades WHERE codigo = $1), (SELECT id FROM personas WHERE telefono = $2),
             $2, $3, $4, $5, $6, $5, $7, $8, $9, $10) RETURNING codigo`,
    [d.unidad || null, d.telefono, d.nombre || null, d.rol_origen, d.tema, d.rol_destino, d.resumen || '', !!d.urgente, !!d.fuera_de_horario, d.estado]);
  return buscarPorCodigo(ctx, 'v_derivaciones', rows[0].codigo);
}

// {id:'D-n', contacto:{nombre, telefono}, fuera_de_horario}
export async function derivar(ctx: Ctx, { telefono, tema, resumen, urgente }: any = {}) {
  const cfg = ctx.cfg;
  const quien = await identificar(ctx, telefono);
  const clave = claveDeTema(ctx, tema, urgente);
  const { rol, contacto } = destinoDe(ctx, clave);
  const ahora = u.ahora();
  const horario = (cfg.contactos[rol] && cfg.contactos[rol]!.horario) || (rol === 'admin' ? cfg.condominio.horario_admin : '24h');
  const fuera = !u.dentroDeHorario(horario, ahora.fecha, ahora.hora);

  const der = await crearDerivacion(ctx, {
    unidad: quien.unidad, nombre: quien.nombre, telefono: u.normalizarTelefono(telefono), rol_origen: quien.rol,
    tema: String(tema || 'otro'), rol_destino: rol, resumen: String(resumen || ''), urgente: !!urgente || clave === 'emergencias',
    fuera_de_horario: fuera, estado: fuera ? 'en_cola' : 'abierta',
  });

  const quienTxt = quien.rol === 'externo' || quien.rol === 'desconocido'
    ? `Externo ${quien.nombre ? quien.nombre + ' ' : '(no registrado) '}${der.telefono}`
    : `${quien.unidad ? quien.unidad + ' · ' : ''}${quien.nombre} (${der.telefono})`;
  const emoji = der.urgente ? '🚨' : '🧑‍💼';
  const txt = `${emoji} Derivación ${der.id}${der.urgente ? ' URGENTE' : ''} · ${quienTxt} · Tema: ${der.tema}\nResumen: ${der.resumen_conversacion || '(sin resumen)'}\nResponde "responder ${der.id} tu respuesta" y se lo paso.`;
  await ctx.enviar(contacto.telefono, txt);
  // Emergencias: admin en copia
  if (clave === 'emergencias' && rol !== 'admin') await avisarRol(ctx, 'admin', `(copia) ${txt}`);

  const data: any = { id: der.id, contacto: { nombre: contacto.nombre, telefono: contacto.telefono }, fuera_de_horario: fuera, rol_destino: rol };
  if (fuera) data.horario = horario;
  if (clave === 'emergencias') data.emergencias = cfg.emergencias || null;
  return u.ok(data);
}

// v2: la administración responde a través del bot. Envía la respuesta al teléfono original
// y marca la derivación como 'respondida' (abierta|en_cola → respondida).
export async function responderDerivacion(ctx: Ctx, id: any, texto: any) {
  const t = String(texto ?? '').trim();
  if (!t) return u.error('Escribe la respuesta para el residente.');
  const antes = await buscarPorCodigo(ctx, 'v_derivaciones', id);
  if (!antes) return u.error(`No existe la derivación ${id}.`);
  if (!antes.telefono) return u.error(`La derivación ${antes.id} no tiene un teléfono al cual responder.`);
  await ctx.c.query(`UPDATE derivaciones SET estado = 'respondida', respuesta = $2, respondida_en = now() WHERE codigo = $1`, [antes.id, t]);
  const item = await buscarPorCodigo(ctx, 'v_derivaciones', id);
  await ctx.enviar(item.telefono, `💬 Respuesta de la administración (${item.id}): ${t}`);
  return u.ok(item);
}
