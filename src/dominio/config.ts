// Identidad, configuración y FAQ
import type { Ctx } from '../contexto.ts';
import * as u from '../util.ts';
import { identificar as identificarBase } from './base.ts';

export const identificar = identificarBase;
export const getConfig = async (ctx: Ctx) => ctx.cfg;

const VACIAS = new Set(('a al como con cual cuales cuando de del el en es esta este hay la las le lo los me mi mis o para por que quiero se si sus su te tengo un una uno y ya hola puedo puede se cuanto donde').split(' '));

function palabras(texto: any) {
  return u.normalizar(texto).replace(/[^a-z0-9ñ ]/g, ' ').split(' ')
    .filter((w) => w.length > 2 && !VACIAS.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(es|s)$/, '') : w));
}

// [{p, r}] coincidencias simples por palabras en FAQ y en el texto del reglamento
export async function buscarFaq(ctx: Ctx, pregunta: string) {
  const cfg = ctx.cfg;
  const q = new Set(palabras(pregunta));
  if (!q.size) return [];
  const puntaje = (texto: string) => {
    const ws = new Set(palabras(texto));
    let n = 0;
    for (const w of q) if (ws.has(w)) n++;
    return n;
  };
  const candidatos: { s: number; p: string; r: string }[] = [];
  for (const f of cfg.faq || []) {
    const s = puntaje(f.p) * 2 + puntaje(f.r);
    if (s > 0) candidatos.push({ s, p: f.p, r: f.r });
  }
  const frases = String(cfg.reglamento_texto || '').split(/(?<=\.)\s+/).filter(Boolean);
  for (const fr of frases) {
    const s = puntaje(fr);
    if (s > 0) candidatos.push({ s, p: 'Reglamento interno', r: fr.trim() });
  }
  return candidatos.sort((a, b) => b.s - a.s).slice(0, 5).map(({ p, r }) => ({ p, r }));
}
