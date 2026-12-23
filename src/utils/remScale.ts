/**
 * Escala un tamaño en px (pensado a 16 px de raíz) según el tamaño de letra
 * actual de <html>. Sirve para props numéricas de librerías (p. ej. `width` de
 * un YAxis de Recharts) que no aceptan rem. Con Normal devuelve el mismo valor.
 */
export function remScale(px: number): number {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return px;
  const root = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(root) && root > 0 ? Math.round((px * root) / 16) : px;
}

/** Tamaño de texto de los ejes de los gráficos (11 px a Normal) que sigue el tamaño de letra. */
export const CHART_TICK_FONT_SIZE = '0.6875rem';
