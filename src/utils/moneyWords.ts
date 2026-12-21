const NUMBER = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 2 });

/**
 * Lectura corta de un importe en centésimas («5 mil», «9,68 millones») para que un
 * cero de más se note. Solo es una ayuda visual: no cambia lo que se guarda.
 */
export function pesosInWords(minor: number): string {
  const pesos = minor / 100;
  if (!Number.isFinite(pesos) || pesos <= 0) return '';
  if (pesos >= 1_000_000) return `${NUMBER.format(pesos / 1_000_000)} ${pesos === 1_000_000 ? 'millón' : 'millones'} de pesos`;
  if (pesos >= 1_000) return `${NUMBER.format(pesos / 1_000)} mil pesos`;
  return `${NUMBER.format(pesos)} pesos`;
}
