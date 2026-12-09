// Ayudantes del dominio que dependen del contexto (configuración y base de datos).
import type { Ctx } from '../contexto.ts';
import * as u from '../util.ts';
import { ahoraIso } from '../util.ts';

// ---------- filas de las vistas → objetos con la forma del MVP ----------
export function aLegacy(r: any): any {
  if (!r) return r;
  const { condominio_id, extra, ...resto } = r;
  const o: any = {};
  for (const [k, v] of Object.entries(resto)) {
    if (v instanceof Date) o[k] = ahoraIso(v);
    else if (v === null && (k === 'creada_por' || k === 'actualizado_en' || k === 'llegada_en' || k === 'entregado_en' || k === 'respondida_en')) continue;
    else o[k] = v;
  }
  return { ...o, ...(extra || {}) };
}

// SELECT sobre una vista, devolviendo objetos legacy
export async function listar(ctx: Ctx, vista: string, donde = 'true', params: any[] = [], orden = 'creado_en DESC', limite = 1000) {
  const { rows } = await ctx.c.query(`SELECT * FROM ${vista} WHERE ${donde} ORDER BY ${orden} LIMIT ${limite}`, params);
  return rows.map(aLegacy);
}

export async function buscarPorCodigo(ctx: Ctx, vista: string, id: any) {
  const idn = String(id ?? '').trim().toUpperCase();
  const { rows } = await ctx.c.query(`SELECT * FROM ${vista} WHERE upper(id) = $1`, [idn]);
  return rows[0] ? aLegacy(rows[0]) : null;
}

// Código legible atómico: 'R-1', 'V-2'...
export async function siguienteCodigo(ctx: Ctx, prefijo: string): Promise<string> {
  return (await ctx.c.query('SELECT siguiente_codigo($1) AS c', [prefijo])).rows[0].c;
}

// Fusiona campos sueltos en la columna extra del registro (lo que el MVP guardaba como propiedades)
export async function marcarExtra(ctx: Ctx, tabla: string, codigo: string, campos: Record<string, any>) {
  await ctx.c.query(`UPDATE ${tabla} SET extra = extra || $2::jsonb WHERE codigo = $1`, [codigo, JSON.stringify(campos)]);
}

// ---------- identidad ----------
const ROLES_PERSONAL = ['caseta', 'admin', 'directiva', 'mantenimiento'];

export async function identificar(ctx: Ctx, telefono: string) {
  const tel = u.normalizarTelefono(telefono);
  const { rows: personal } = await ctx.c.query(
    `SELECT pe.rol, p.nombre FROM personal pe JOIN personas p ON p.id = pe.persona_id WHERE p.telefono = $1`, [tel]);
  for (const rol of ROLES_PERSONAL) {
    const f = personal.find((x) => x.rol === rol);
    // 'mantenimiento' no es un rol del contrato: se trata como admin
    if (f) return { rol: rol === 'mantenimiento' ? 'admin' : rol, nombre: f.nombre, unidad: null } as any;
  }
  const { rows: res } = await ctx.c.query(
    `SELECT u.codigo, p.nombre FROM residencias re JOIN personas p ON p.id = re.persona_id JOIN unidades u ON u.id = re.unidad_id
     WHERE p.telefono = $1 ORDER BY length(u.codigo), u.codigo`, [tel]);
  if (res.length) {
    const o: any = { rol: 'residente', nombre: res[0].nombre, unidad: res[0].codigo };
    if (res.length > 1) o.unidades = res.map((x) => x.codigo);
    return o;
  }
  const ext = ((ctx.cfg.demo || {}).externos || []).find((e: any) => u.normalizarTelefono(e.telefono) === tel);
  return { rol: 'externo', nombre: ext ? ext.nombre : null, unidad: null } as any;
}

// ---------- unidades ----------
export function unidadPorId(ctx: Ctx, id: string) {
  return ctx.cfg.unidades.find((x) => x.id === id) || null;
}

// Busca una unidad por texto libre ("Mz 1 - Casa 3", "mz1 casa 3", "casa 3")
export function buscarUnidad(ctx: Ctx, texto: any) {
  const unidades = ctx.cfg.unidades || [];
  const compacto = (s: any) => u.normalizar(s).replace(/[^a-z0-9]/g, '');
  const q = compacto(texto);
  if (!q) return null;
  const exacta = unidades.find((x) => compacto(x.id) === q);
  if (exacta) return exacta;
  const parciales = unidades.filter((x) => compacto(x.id).endsWith(q) || compacto(x.id).includes(q));
  return parciales.length === 1 ? parciales[0] : null;
}

export async function buscarUnidadPorTelefono(ctx: Ctx, telefono: string) {
  const tel = u.normalizarTelefono(telefono);
  const { rows } = await ctx.c.query(
    `SELECT u.codigo, p.nombre FROM residencias re JOIN personas p ON p.id = re.persona_id JOIN unidades u ON u.id = re.unidad_id
     WHERE p.telefono = $1 ORDER BY length(u.codigo), u.codigo LIMIT 1`, [tel]);
  if (!rows[0]) return null;
  return { unidad: unidadPorId(ctx, rows[0].codigo)!, residente: { nombre: rows[0].nombre, telefono: tel } };
}

// Datos del que escribe; error si no es residente con unidad
export async function residenteDe(ctx: Ctx, telefono: string) {
  const enc = await buscarUnidadPorTelefono(ctx, telefono);
  if (!enc) return u.error('Este número no está registrado como residente del condominio.');
  return u.ok({ unidad: enc.unidad.id, nombre: enc.residente.nombre, telefono: u.normalizarTelefono(telefono), unidadCfg: enc.unidad });
}

// Estado de expensas de una unidad, calculado de los cargos (siempre al día, sin caché)
export async function moraDe(ctx: Ctx, unidad: string) {
  const { rows } = await ctx.c.query('SELECT meses, saldo_centavos FROM unidades_mora WHERE codigo = $1', [unidad]);
  const meses = rows[0]?.meses ?? 0;
  const saldo = (rows[0]?.saldo_centavos ?? 0) / 100;
  return { estado: meses > 0 ? 'en_mora' : 'al_dia', saldo, meses };
}

// ---------- ruteo y avisos ----------
export function destinoDe(ctx: Ctx, tema: string) {
  const cfg = ctx.cfg;
  let rol = (cfg.ruteo || {})[tema] || (cfg.ruteo || {}).otro || 'admin';
  let contacto = cfg.contactos[rol];
  if (!contacto || !contacto.telefono) { rol = 'admin'; contacto = cfg.contactos.admin; }
  return { rol, contacto: contacto! };
}

export async function avisarRol(ctx: Ctx, rol: string, texto: string) {
  const c = ctx.cfg.contactos[rol];
  if (c && c.telefono) await ctx.enviar(c.telefono, texto);
  return c || null;
}

export async function avisarTema(ctx: Ctx, tema: string, texto: string) {
  const { rol, contacto } = destinoDe(ctx, tema);
  await ctx.enviar(contacto.telefono, texto);
  return { rol, contacto };
}

// Bloquea (hasta el fin de la transacción) a quien intente tomar la misma clave a la vez.
// Sirve para reglas que la base no puede expresar con un índice (límite mensual por unidad, cupo de franja).
export async function bloquear(ctx: Ctx, clave: string) {
  await ctx.c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${ctx.cond}:${clave}`]);
}

