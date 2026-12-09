// Proveedor simulado: no llama a ninguna API. Sirve para pruebas y para la prueba de carga.
// Imita el patrón real del agente: ante un mensaje consulta una herramienta y luego responde (2 llamadas por mensaje).
//   SIMULADO_LATENCIA_MS  espera por llamada (por defecto 0)
//   SIMULADO_ERROR_CUOTA  probabilidad (0 a 1) de responder como si el proveedor estuviera sin cuota
import { errorLLM } from '../llm.ts';

export const modelo = () => 'simulado';
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function generar({ mensajes, herramientas = [] }: any) {
  const lat = Number(process.env.SIMULADO_LATENCIA_MS) || 0;
  if (lat) await espera(lat * (0.5 + Math.random()));
  if (Math.random() < (Number(process.env.SIMULADO_ERROR_CUOTA) || 0)) throw errorLLM('CUOTA', 'simulado: sin cuota');

  const ultimo = mensajes[mensajes.length - 1];
  const uso = { entrada: 6000, salida: 150, cache: 0 };
  if (ultimo && ultimo.rol === 'herramienta') {
    return { texto: '✅ Listo (respuesta simulada).', llamadas: [], uso, modelo: modelo() };
  }
  const tieneFaq = herramientas.some((h: any) => h.nombre === 'buscarFaq');
  if (tieneFaq) {
    return { texto: '', llamadas: [{ id: 'sim-1', nombre: 'buscarFaq', args: { pregunta: String(ultimo?.texto || 'horarios') } }], uso, modelo: modelo() };
  }
  return { texto: 'Hola, soy el asistente (respuesta simulada).', llamadas: [], uso, modelo: modelo() };
}
