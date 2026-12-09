// Comunicados masivos a residentes
const store = require('../store');
const u = require('./util');

// filtro opcional: primer segmento del id de unidad ("Mz 1", "Torre A")
function enviarComunicado({ texto, filtro } = {}) {
  if (!texto || !String(texto).trim()) return u.error('El comunicado no tiene texto.');
  const cfg = u.getConfig();
  const compacto = (s) => u.normalizar(s).replace(/[^a-z0-9]/g, '');
  const f = filtro ? compacto(filtro) : '';
  const unidades = (cfg.unidades || []).filter((un) => !f || compacto(String(un.id).split(' - ')[0]) === f || compacto(un.id) === f);
  if (f && !unidades.length) return u.error(`Ninguna unidad coincide con "${filtro}".`);
  const telefonos = [...new Set(unidades.flatMap((un) => (un.residentes || []).map((r) => u.normalizarTelefono(r.telefono))))];

  const db = store.leer();
  const id = store.siguienteId('C');
  const com = { id, texto: String(texto).trim(), filtro: filtro || null, destinatarios: telefonos.length, creado_en: u.ahoraIso() };
  db.comunicados.push(com);
  store.guardar(db);
  for (const t of telefonos) u.enviar(t, `📢 Comunicado de ${cfg.condominio.nombre}:\n${com.texto}`);
  return u.ok({ id, enviados: telefonos.length, comunicado: com });
}

module.exports = { enviarComunicado };
