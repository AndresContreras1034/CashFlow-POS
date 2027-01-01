/** "1700000.5" → "1.700.000,5" (miles con punto, decimales con coma, como en Colombia). */
export const groupAmount = (raw: string): string => {
  const [whole, fraction] = raw.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return fraction === undefined ? grouped : `${grouped},${fraction}`;
};

/** Un importe pegado desde Excel con formato de EE. UU. («28,000» o «28000.00»), o `null` si no lo es. */
export const pastedAmount = (text: string, decimals: number): string | null => {
  const clean = text.replace(/[$\s]/g, '');
  const us = /^(\d{1,3}(?:,\d{3})+)(\.\d{1,2})?$/.exec(clean) ?? (decimals <= 0 ? /^(\d+)(\.\d{1,2})$/.exec(clean) : null);
  if (!us) return null;
  return us[1].replace(/,/g, '') + (decimals > 0 ? us[2] ?? '' : '');
};

/** Lo que se ve en el campo → el texto sin miles que entiende `parseMoneyInput`. */
export const ungroupAmount = (text: string, decimals: number): string => {
  // Un punto recién escrito al final es la coma decimal; los demás puntos son de miles.
  const typed = decimals > 0 ? text.replace(/\.$/, ',') : text;
  const [head, ...rest] = typed.split(',');
  // Sin ceros a la izquierda: escribir después del «0» inicial no debe dar «028.000».
  const whole = head.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  if (decimals <= 0 || rest.length === 0) return whole;
  return `${whole || '0'}.${rest.join('').replace(/\D/g, '').slice(0, decimals)}`;
};
