// Comandos rápidos (sin IA) para caseta, admin y la respuesta sí/no del residente.
// Tolerantes a mayúsculas, tildes y guion: "ingreso v12" = "ingresó V-12".
// intentar() devuelve el texto de respuesta, o null si el mensaje no es un comando
// (entonces el router se lo pasa al agente).

// Estado corto de la conversación, guardado en la base (ver mensajeria/estado.ts).
// Ej.: un comunicado esperando el "sí" del admin.
export interface EstadoConv {
  obtener(clave: string): Promise<any>;
  guardar(clave: string, valor: any): Promise<void>;
  borrar(clave: string): Promise<void>;
}

// minúsculas, sin tildes, espacios colapsados
export function normalizar(texto: any) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

// quita puntuación final ("listo PG-2." → "listo pg-2")
function limpiar(t: string) {
  return t.replace(/[\s.!¡?¿,;]+$/g, '').replace(/^[\s¡¿]+/, '');
}

const ID = (pref: string) => `(?:${pref}\\s*-?\\s*)`;
const fmt = (pref: string, n: any) => `${pref}-${Number(n)}`;

function resultado(res: any, okTexto: any) {
  if (!res || typeof res !== 'object') return '⚠️ No pude completar la acción.';
  if (res.ok) return typeof okTexto === 'function' ? okTexto(res.data) : okTexto;
  return `⚠️ ${res.error || 'No pude completar la acción.'}`;
}

async function llamar(fn: any, ...args: any[]) {
  try {
    return await fn(...args);
  } catch (e: any) {
    return { ok: false, error: e.message || 'Error interno.' };
  }
}

// ---------- unidad en texto libre ("Mz 3 - Casa 12", "mz 3 casa 12", "casa 12") ----------
function tokensUnidad(s: any) {
  return normalizar(s)
    .replace(/\bmanzano\b/g, 'mz')
    .replace(/[-,.:#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Busca la unidad al inicio de `resto`. Devuelve { unidad, descripcion } o null.
export function extraerUnidad(resto: string, unidades: any[]) {
  const r = tokensUnidad(resto);
  const candidatos: { forma: string; id: string }[] = [];
  for (const u of unidades) {
    const completo = tokensUnidad(u.id);
    const partes = completo.split(' ');
    const formas = [completo];
    if (partes.length >= 2) formas.push(partes.slice(-2).join(' ')); // "casa 12"
    if (partes.length >= 1) formas.push(partes[partes.length - 1]); // "12" / "3b"
    for (const f of formas) candidatos.push({ forma: f, id: u.id });
  }
  // la forma más larga primero; una forma corta solo vale si es única
  candidatos.sort((a, b) => b.forma.length - a.forma.length);
  for (const c of candidatos) {
    if (r === c.forma || r.startsWith(c.forma + ' ')) {
      const mismos = new Set(candidatos.filter((x) => x.forma === c.forma).map((x) => x.id));
      if (mismos.size > 1) continue;
      const descripcion = r.slice(c.forma.length).trim();
      return { unidad: c.id, descripcion };
    }
  }
  return null;
}

// ---------- ayuda ----------
const AYUDA: Record<string, string> = {
  caseta: [
    '🛡️ *Comandos de caseta*',
    '• ingresó V-12 · no llegó V-12 · no autorizado V-12',
    '• llegó paquete Mz 3 - Casa 12 caja de DHL',
    '• entregado P-3',
    '• listo PG-2 · no puedo PG-2',
    '• responder D-3 <respuesta> (si te llegó una derivación)',
    'También puedes escribir normal, ej.: "en caseta Pedro Rojas para la casa 12" o "reserva la churrasquera 2 el sábado en la noche para la casa 12".',
  ].join('\n'),
  admin: [
    '🗂️ *Comandos de administración*',
    '• aprobar R-15 · rechazar R-15 <motivo>',
    '• en proceso TK-7 · resuelto TK-7',
    '• comunicado: <texto> (te pido confirmación antes de enviarlo)',
    '• responder D-3 <tu respuesta> (le llega a quien escribió, por este bot)',
    'También puedes escribir normal, ej.: "¿quién debe expensas?" o "¿qué hay para mañana?".',
  ].join('\n'),
};

// ---------- responder una derivación: "responder D-3 texto" ----------
// Devuelve el texto de respuesta, o null si el mensaje no es este comando.
async function comandoResponder(d: any, t: string, original: string) {
  const m = t.match(new RegExp(`^responder\\s+${ID('d')}(\\d+)(?:\\s*[:,.-]?\\s*([\\s\\S]*))?$`));
  if (!m) return null;
  const id = fmt('D', m[1]);
  // texto tal cual lo escribió (con mayúsculas y tildes)
  const mo = String(original).match(/^\s*responder\s+d\s*-?\s*\d+\s*[:,.-]?\s*([\s\S]*)$/i);
  const texto = ((mo && mo[1]) || '').trim();
  if (!texto) return `Escribe la respuesta después del id. Ej.: responder ${id} Ya coordinamos con el plomero para mañana a las 10.`;
  return resultado(await llamar(d.responderDerivacion, id, texto), `✅ Le envié tu respuesta a quien originó ${id}. Quedó marcada como *respondida*.`);
}

// ---------- comandos por rol ----------
async function comandosCaseta(d: any, t: string, original: string) {
  let m: RegExpMatchArray | null;

  if ((m = t.match(new RegExp(`^(?:ingreso|entro)\\s+${ID('v')}?(\\d+)$`)))) {
    const id = fmt('V', m[1]);
    return resultado(await llamar(d.marcarVisita, id, 'ingresó'), `✅ ${id}: ingreso registrado. Le avisé al residente.`);
  }
  if ((m = t.match(new RegExp(`^no\\s+llego\\s+${ID('v')}?(\\d+)$`)))) {
    const id = fmt('V', m[1]);
    return resultado(await llamar(d.marcarVisita, id, 'no_llegó'), `✅ ${id} marcada como "no llegó". Le avisé al residente.`);
  }
  if ((m = t.match(new RegExp(`^(?:no\\s+autorizad[oa]|rechazad[oa])\\s+${ID('v')}(\\d+)$`)))) {
    const id = fmt('V', m[1]);
    return resultado(await llamar(d.marcarVisita, id, 'rechazada'), `✅ ${id} marcada como no autorizada. Le avisé al residente.`);
  }
  if ((m = t.match(new RegExp(`^(?:entregado|entregada|recogido|recogida)\\s+${ID('p')}?(\\d+)$`)))) {
    const id = fmt('P', m[1]);
    return resultado(await llamar(d.marcarEntregado, id), `✅ ${id} marcado como entregado.`);
  }
  if ((m = t.match(new RegExp(`^listo\\s+${ID('pg')}?(\\d+)$`)))) {
    const id = fmt('PG', m[1]);
    return resultado(await llamar(d.marcarPedido, id, 'listo'), `✅ ${id} listo. Le avisé al residente.`);
  }
  if ((m = t.match(new RegExp(`^no\\s+(?:puedo|es posible|se puede)\\s+${ID('pg')}?(\\d+)$`)))) {
    const id = fmt('PG', m[1]);
    return resultado(await llamar(d.marcarPedido, id, 'no_posible'), `✅ ${id} marcado como no posible. Le avisé al residente.`);
  }
  if ((m = t.match(/^llego\s+(?:un\s+|una\s+)?(?:paquete|encomienda|delivery|pedido)\s+(?:para\s+)?(?:la\s+|el\s+)?(.+)$/))) {
    const config: any = (await llamar(d.getConfig)) || {};
    const unidades = Array.isArray(config.unidades) ? config.unidades : [];
    const u = extraerUnidad(m[1], unidades);
    if (!u) return null; // que lo intente el agente (puede preguntar la unidad)
    // descripción: tomar el texto original equivalente (con tildes) si se puede
    const descripcion = u.descripcion ? descripcionOriginal(original, u.descripcion) : 'paquete';
    return resultado(
      await llamar(d.llegadaPaquete, { unidad: u.unidad, descripcion }),
      (data: any) => `📦 Registrado${data && data.id ? ` ${data.id}` : ''}: ${descripcion} para ${u.unidad}. Le avisé al residente.`
    );
  }
  return null;
}

// Recupera del texto original el tramo final que corresponde a la descripción normalizada.
function descripcionOriginal(original: string, descNorm: string) {
  const palabras = String(original).trim().split(/\s+/);
  const n = descNorm.split(' ').length;
  const tramo = palabras.slice(-n).join(' ');
  return tokensUnidad(tramo) === descNorm ? tramo : descNorm;
}

async function comandosAdmin(d: any, t: string, original: string, estado: EstadoConv) {
  let m: RegExpMatchArray | null;

  // confirmación de un comunicado pendiente
  const pendiente = await estado.obtener('comunicado');
  if (pendiente) {
    if (/^(si|sí|dale|ok|envialo|enviar|si,? envialo|confirmo)$/.test(t)) {
      await estado.borrar('comunicado');
      return resultado(
        await llamar(d.enviarComunicado, pendiente),
        (data: any) => `📢 Comunicado enviado${data && data.id ? ` (${data.id})` : ''}${data && data.enviados != null ? ` a ${data.enviados} residentes` : ''}.`
      );
    }
    if (/^(no|cancelar|cancela|mejor no)$/.test(t)) {
      await estado.borrar('comunicado');
      return 'Listo, no envié el comunicado.';
    }
  }

  if ((m = t.match(new RegExp(`^aprobar\\s+${ID('r')}?(\\d+)$`)))) {
    const id = fmt('R', m[1]);
    return resultado(await llamar(d.aprobarReserva, id), `✅ ${id} aprobada. Le avisé al residente.`);
  }
  if ((m = t.match(new RegExp(`^rechazar\\s+${ID('r')}?(\\d+)(?:\\s*[:,.-]?\\s*(.*))?$`)))) {
    const id = fmt('R', m[1]);
    const mo = String(original).match(/^\s*rechazar\s+r?\s*-?\s*\d+\s*[:,.-]?\s*([\s\S]*)$/i);
    const motivo = (mo && mo[1].trim()) || 'Sin motivo indicado';
    return resultado(await llamar(d.rechazarReserva, id, motivo), `✅ ${id} rechazada (${motivo}). Le avisé al residente.`);
  }
  if ((m = t.match(new RegExp(`^(en proceso|resuelto|resuelta)\\s+${ID('tk')}?(\\d+)$`)))) {
    const id = fmt('TK', m[2]);
    const estado = m[1] === 'en proceso' ? 'en_proceso' : 'resuelto';
    return resultado(
      await llamar(d.actualizarTicket, id, estado),
      `✅ ${id} → ${estado === 'en_proceso' ? 'en proceso' : 'resuelto'}. Le avisé al residente.`
    );
  }
  if (/^comunicado\s*:/.test(t)) {
    const texto = String(original).replace(/^\s*comunicado\s*:\s*/i, '').trim();
    if (!texto) return 'Escribe el texto después de "comunicado:". Ej.: comunicado: mañana corte de agua de 9 a 13.';
    await estado.guardar('comunicado', { texto });
    return `📢 Este comunicado irá a *todos los residentes*:\n\n"${texto}"\n\n¿Lo envío? (sí / no)`;
  }
  return null;
}

async function respuestaResidente(d: any, t: string, telefono: string) {
  const si = /^(si|si autorizo|autorizo|si,? que pase|que pase|si,? dejalo pasar|dejalo pasar|si,? dejala pasar|dejala pasar)$/;
  const no = /^(no|no autorizo|no lo conozco|no la conozco|que no pase|no,? que no pase)$/;
  let autoriza = null;
  if (si.test(t)) autoriza = true;
  else if (no.test(t)) autoriza = false;
  if (autoriza === null) return null;

  const res = await llamar(d.responderAutorizacion, telefono, autoriza);
  // sin autorización pendiente: el "sí/no" es para la conversación con el agente
  if (!res || !res.ok) return null;
  return autoriza
    ? '✅ Listo, le avisé a la caseta que *autorizas* el ingreso.'
    : '🚫 Entendido, le avisé a la caseta que *no autorizas* el ingreso.';
}

/**
 * Intenta resolver el mensaje como comando.
 * @returns respuesta, o null si no es comando (entonces lo atiende el agente)
 */
export async function intentar({ telefono, texto, rol, d, estado }: { telefono: string; texto: string; rol: string; d: any; estado: EstadoConv }): Promise<string | null> {
  const t = limpiar(normalizar(texto));
  if (!t) return null;
  const esAdmin = rol === 'admin' || rol === 'directiva';

  if ((rol === 'caseta' || esAdmin) && /^(ayuda|comandos|menu|\?)$/.test(t)) {
    return AYUDA[rol === 'caseta' ? 'caseta' : 'admin'];
  }
  // la caseta también recibe derivaciones (emergencias, seguridad), así que también puede responder
  if (rol === 'caseta' || esAdmin) {
    const r = await comandoResponder(d, t, texto);
    if (r) return r;
  }
  if (rol === 'caseta') return comandosCaseta(d, t, texto);
  if (esAdmin) return comandosAdmin(d, t, texto, estado);
  if (rol === 'residente') return respuestaResidente(d, t, telefono);
  return null;
}
