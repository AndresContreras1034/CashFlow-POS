/** "1700000.5" → "1.700.000,5" (miles con punto, decimales con coma, como en Colombia). */
export const groupAmount = (raw: string): string => {
  const [whole, fraction] = raw.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return fraction === undefined ? grouped : `${grouped},${fraction}`;
};

/** Lo que se ve en el campo → el texto sin miles que entiende `parseMoneyInput`. */
export const ungroupAmount = (text: string, decimals: number): string => {
  // Un punto recién escrito al final es la coma decimal; los demás puntos son de miles.
  const typed = decimals > 0 ? text.replace(/\.$/, ',') : text;
  const [head, ...rest] = typed.split(',');
  const whole = head.replace(/\D/g, '');
  if (decimals <= 0 || rest.length === 0) return whole;
  return `${whole || '0'}.${rest.join('').replace(/\D/g, '').slice(0, decimals)}`;
};
