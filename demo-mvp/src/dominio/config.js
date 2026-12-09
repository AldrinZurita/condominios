// Identidad, configuración y FAQ
const { getConfig, normalizar, normalizarTelefono, buscarUnidadPorTelefono } = require('./util');

// {rol:'residente'|'caseta'|'admin'|'directiva'|'externo', nombre, unidad}
// Enfoque v2: un número no registrado es 'externo' (técnicos, proveedores, repartidores, visitas).
// Si está en demo.externos, se devuelve su nombre.
function identificar(telefono) {
  const tel = normalizarTelefono(telefono);
  const cfg = getConfig();
  for (const rol of ['caseta', 'admin', 'directiva', 'mantenimiento']) {
    const c = cfg.contactos[rol];
    if (c && normalizarTelefono(c.telefono) === tel) {
      // 'mantenimiento' no es un rol del contrato: se trata como admin
      return { rol: rol === 'mantenimiento' ? 'admin' : rol, nombre: c.nombre, unidad: null };
    }
  }
  const unidades = (cfg.unidades || []).filter((u) => (u.residentes || []).some((r) => normalizarTelefono(r.telefono) === tel));
  if (unidades.length) {
    const enc = buscarUnidadPorTelefono(tel);
    const res = { rol: 'residente', nombre: enc.residente.nombre, unidad: unidades[0].id };
    if (unidades.length > 1) res.unidades = unidades.map((u) => u.id); // multiunidad
    return res;
  }
  const ext = ((cfg.demo || {}).externos || []).find((e) => normalizarTelefono(e.telefono) === tel);
  return { rol: 'externo', nombre: ext ? ext.nombre : null, unidad: null };
}

const VACIAS = new Set(('a al como con cual cuales cuando de del el en es esta este hay la las le lo los me mi mis o para por que quiero se si sus su te tengo un una uno y ya hola puedo puede se cuanto donde').split(' '));

function palabras(texto) {
  return normalizar(texto).replace(/[^a-z0-9ñ ]/g, ' ').split(' ')
    .filter((w) => w.length > 2 && !VACIAS.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(es|s)$/, '') : w));
}

// [{p, r}] coincidencias simples por palabras en FAQ y en el texto del reglamento
function buscarFaq(pregunta) {
  const cfg = getConfig();
  const q = new Set(palabras(pregunta));
  if (!q.size) return [];
  const puntaje = (texto) => {
    const ws = new Set(palabras(texto));
    let n = 0;
    for (const w of q) if (ws.has(w)) n++;
    return n;
  };
  const candidatos = [];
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

module.exports = { identificar, getConfig, buscarFaq };
