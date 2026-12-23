/**
 * Texto libre que sale hacia el PC. El PC rechaza el elemento entero (informe, edición, fiado) si el texto lleva
 * «<», «>» o caracteres de control (`seller_reports/validate.rs`, `sale_edits/parse.rs`, `fiados/import.rs`);
 * el celular los acepta al escribir. Aquí se sustituyen por equivalentes visuales para que el elemento no se pierda:
 * «<» → «‹», «>» → «›» y los controles (salvo salto de línea y tabulador) → espacio. M5, divergencia D-01.
 */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

export function safeText(value: string): string {
  return value.replace(/</g, '‹').replace(/>/g, '›').replace(CONTROL, ' ');
}

/** Igual que `safeText`, para textos opcionales (los vacíos se quedan como están). */
export const safeOptional = <T extends string | null | undefined>(value: T): T =>
  (typeof value === 'string' ? (safeText(value) as T) : value);
