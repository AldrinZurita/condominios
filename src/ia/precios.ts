// Precios por millón de tokens (US$). Verificados en la documentación de Anthropic (tabla de modelos de nov. 2026);
// los de Gemini vienen de fuentes secundarias: revisarlos en la página oficial antes de usar el costo para cobrar a un cliente.
// Un modelo que no esté aquí registra costo 0 (los tokens se ven igual).
interface Precio {
  entrada: number;
  salida: number;
  leer?: number;       // lectura de caché, como fracción del precio de entrada (por defecto 0,1)
  escribir?: number;   // escritura de caché de 5 min, como fracción del precio de entrada (por defecto 1,25)
  umbral?: number;     // si el prompt supera estos tokens, rige el precio "largo" (Haiku 5.5: 100.000)
  entradaLargo?: number;
  salidaLargo?: number;
}

const PRECIOS: Record<string, Precio> = {
  'claude-haiku-5-5': { entrada: 0.10, salida: 0.50, umbral: 100_000, entradaLargo: 0.50, salidaLargo: 2.50 },
  'claude-sonnet-5-5': { entrada: 2, salida: 10, leer: 0.05 },
  'claude-opus-5-5': { entrada: 4, salida: 20, leer: 0.05 },
  'gemini-3.1-flash-lite': { entrada: 0.25, salida: 1.5 },
  'gemini-3.5-flash-lite': { entrada: 0.30, salida: 2.5 },
  'gemini-3.8-flash': { entrada: 0.75, salida: 3.75 },
};

// 1 token a US$ x por millón = x millonésimas de dólar: la cuenta es directa.
//  entrada = tokens nuevos sin caché · cache = tokens leídos de caché · escritura = tokens escritos a caché
export function costoMicroUsd(modelo: string, entrada: number, salida: number, cache = 0, escritura = 0): number {
  const p = PRECIOS[modelo];
  if (!p) return 0;
  const largo = p.umbral != null && entrada + cache + escritura > p.umbral;
  const pe = largo ? (p.entradaLargo ?? p.entrada) : p.entrada;
  const ps = largo ? (p.salidaLargo ?? p.salida) : p.salida;
  return Math.round(entrada * pe + cache * pe * (p.leer ?? 0.1) + escritura * pe * (p.escribir ?? 1.25) + salida * ps);
}
