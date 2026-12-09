// Expensas: se calculan de los cargos mensuales (no hay pagos reales en esta etapa)
import type { Ctx } from '../contexto.ts';
import * as u from '../util.ts';
import { buscarUnidad, destinoDe, identificar, moraDe, residenteDe } from './base.ts';
import { crearDerivacion } from './derivaciones.ts';
import { titularDe } from './reservas.ts';

const SUPERVISORES = ['admin', 'directiva'];

// {estado, saldo, meses, como_pagar}. v2: admin/directiva pueden pasar `unidad`.
export async function consultarExpensas(ctx: Ctx, telefono: string, unidad?: string) {
  const cfg = ctx.cfg;
  let uc: any;
  const ident = await identificar(ctx, telefono);
  if (SUPERVISORES.includes(ident.rol)) {
    if (!unidad) return u.error('Indica la unidad que quieres consultar (ej. "Mz 2 - Casa 7"), o pide el estado de cuentas general.');
    uc = buscarUnidad(ctx, unidad);
    if (!uc) return u.error(`No encontré la unidad "${unidad}".`);
  } else {
    const quien: any = await residenteDe(ctx, telefono);
    if (!quien.ok) return quien;
    uc = quien.data.unidadCfg;
  }
  const e = await moraDe(ctx, uc.id);
  return u.ok({
    unidad: uc.id,
    estado: e.estado,
    saldo: e.saldo,
    meses: e.meses,
    monto_mensual: (cfg.expensas || {}).monto_mensual ?? null,
    moneda: (cfg.expensas || {}).moneda || 'Bs',
    como_pagar: (cfg.expensas || {}).como_pagar || 'Consulta con la administración.',
  });
}

// Avisa al admin para que valide el comprobante (no marca como pagado). Queda registrado como derivación.
export async function registrarComprobante(ctx: Ctx, telefono: string, nota?: string) {
  const quien: any = await residenteDe(ctx, telefono);
  if (!quien.ok) return quien;
  const { rol, contacto } = destinoDe(ctx, 'expensas');
  const der = await crearDerivacion(ctx, {
    unidad: quien.data.unidad, nombre: quien.data.nombre, telefono: quien.data.telefono, rol_origen: 'residente',
    tema: 'comprobante de pago', rol_destino: rol, resumen: String(nota || 'El residente envió un comprobante de pago.'), urgente: false, estado: 'abierta',
  });
  await ctx.enviar(contacto.telefono, `💵 Comprobante de pago (${der.id}) · ${der.unidad} (${der.residente}) · "${der.resumen_conversacion}". Valídalo y actualiza el estado de expensas. Responde "responder ${der.id} tu respuesta" y se lo paso.`);
  return u.ok({ id: der.id, unidad: der.unidad, enviado_a: { nombre: contacto.nombre, telefono: contacto.telefono } });
}

// {morosos:[{unidad, residente, saldo, meses}], al_dia:n, total_adeudado}
// Solo admin/directiva: si se pasa `telefono` se valida el rol (la API del panel lo llama sin teléfono).
export async function estadoCuentas(ctx: Ctx, telefono?: string) {
  if (telefono) {
    const ident = await identificar(ctx, telefono);
    if (!SUPERVISORES.includes(ident.rol)) return u.error('El estado de cuentas solo lo pueden ver la administración y la directiva.');
  }
  const { rows } = await ctx.c.query('SELECT codigo, meses, saldo_centavos FROM unidades_mora WHERE meses > 0 ORDER BY saldo_centavos DESC, codigo');
  const morosos = rows.map((r) => {
    const un = ctx.cfg.unidades.find((x) => x.id === r.codigo);
    const tit = un ? titularDe(un) : null;
    return { unidad: r.codigo, residente: tit ? tit.nombre : null, saldo: r.saldo_centavos / 100, meses: r.meses };
  });
  const total = morosos.reduce((acc, m) => acc + m.saldo, 0);
  return u.ok({ morosos, al_dia: (ctx.cfg.unidades || []).length - morosos.length, total_adeudado: total, moneda: (ctx.cfg.expensas || {}).moneda || 'Bs' });
}
