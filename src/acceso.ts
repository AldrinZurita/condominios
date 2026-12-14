// Acceso al panel con una clave compartida (PANEL_PASSWORD). Sin esa variable no hay login (desarrollo local).
// Es un candado simple para la demo y el piloto; el login por usuario y condominio llega en la fase 3.
// Rutas públicas: /api/health (monitor de Railway), /login.html, /estilos.css y POST /login.
// /webhook (WhatsApp) es público a propósito: Meta no tiene la clave; ahí se valida la firma de cada mensaje.
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';

const DIAS = 7;
const PUBLICAS = new Set(['/api/health', '/login.html', '/estilos.css', '/login', '/logout', '/webhook', '/privacidad.html', '/eliminar-datos.html']);
const hmac = (secreto: string, txt: string) => crypto.createHmac('sha256', secreto).update(txt).digest('hex');
const igual = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export function activarAcceso(app: FastifyInstance, clave = process.env.PANEL_PASSWORD) {
  if (!clave) return false;
  // la cookie se firma con un secreto derivado de la clave: cambiar la clave cierra todas las sesiones
  const secreto = process.env.SESION_SECRETO || crypto.createHash('sha256').update('sesion:' + clave).digest('hex');
  const intentos = new Map<string, { n: number; hasta: number }>();

  const cookie = (req: any, nombre: string) => {
    const m = String(req.headers.cookie || '').split(';').map((s) => s.trim()).find((s) => s.startsWith(nombre + '='));
    return m ? decodeURIComponent(m.slice(nombre.length + 1)) : '';
  };
  const valida = (req: any) => {
    const [exp, firma] = cookie(req, 'sesion').split('.');
    return !!exp && !!firma && Number(exp) > Date.now() && igual(firma, hmac(secreto, exp));
  };
  const poner = (req: any, reply: any, valor: string, maxAge: number) => {
    const seguro = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    reply.header('Set-Cookie', `sesion=${valor}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${seguro}`);
  };

  app.addHook('onRequest', async (req, reply) => {
    const ruta = req.url.split('?')[0];
    if (PUBLICAS.has(ruta) || valida(req)) return;
    if (ruta.startsWith('/api/')) return reply.code(401).send({ ok: false, error: 'Sesión requerida.' });
    return reply.redirect('/login.html');
  });

  app.post('/login', async (req, reply) => {
    const ip = req.ip;
    const t = intentos.get(ip);
    if (t && t.hasta > Date.now() && t.n >= 8) return reply.code(429).send({ ok: false, error: 'Demasiados intentos. Espera unos minutos.' });
    const dada = String((req.body as any)?.clave ?? '');
    if (!igual(hmac(secreto, dada), hmac(secreto, clave))) {
      intentos.set(ip, { n: (t && t.hasta > Date.now() ? t.n : 0) + 1, hasta: Date.now() + 5 * 60_000 });
      return reply.code(401).send({ ok: false, error: 'Clave incorrecta.' });
    }
    intentos.delete(ip);
    const exp = String(Date.now() + DIAS * 86_400_000);
    poner(req, reply, `${exp}.${hmac(secreto, exp)}`, DIAS * 86_400);
    return { ok: true };
  });

  app.post('/logout', async (req, reply) => {
    poner(req, reply, '', 0);
    return { ok: true };
  });
  return true;
}
