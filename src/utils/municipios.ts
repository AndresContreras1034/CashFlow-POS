/**
 * Municipios de la zona de reparto. Lista única y reutilizable: la misma
 * (nombres canónicos y reglas) que usa el PC. El campo de la tienda sigue
 * siendo texto libre, así que nada de aquí cambia lo que se guarda o exporta.
 */
export interface Municipio {
  /** Nombre canónico tal como se guarda. */
  nombre: string;
  /** Sin tildes, en minúsculas y sin espacios sobrantes: solo para comparar. */
  clave: string;
  departamento: string;
  /** Vecino obvio de la ruta que el usuario no citó expresamente. */
  sugerido: boolean;
}

export const OTRO_MUNICIPIO = '__otro__';
export const MUNICIPIO_POR_DEFECTO = 'Bogotá';

/** Clave de comparación: sin tildes, minúsculas, espacios colapsados. */
export function claveMunicipio(texto: string): string {
  return texto.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

const m = (nombre: string, departamento: string, sugerido = false): Municipio =>
  ({ nombre, clave: claveMunicipio(nombre), departamento, sugerido });

export const MUNICIPIOS: readonly Municipio[] = [
  m('Bogotá', 'Bogotá D.C.'),
  m('Girardot', 'Cundinamarca'),
  m('Melgar', 'Tolima'),
  m('Tocaima', 'Cundinamarca'),
  m('Apulo', 'Cundinamarca'),
  m('La Mesa', 'Cundinamarca'),
  m('Anapoima', 'Cundinamarca', true),
  m('Tena', 'Cundinamarca'),
  m('Mesitas del Colegio', 'Cundinamarca'),
  m('San Antonio del Tequendama', 'Cundinamarca'),
  m('Agua de Dios', 'Cundinamarca', true),
  m('Ricaurte', 'Cundinamarca', true),
];

/** Alias comunes escritos a mano que apuntan al canónico. */
const ALIAS: Record<string, string> = {
  mesitas: 'Mesitas del Colegio',
  'el colegio': 'Mesitas del Colegio',
  'san antonio': 'San Antonio del Tequendama',
  bogota: 'Bogotá',
  'bogota d.c.': 'Bogotá',
  'bogota dc': 'Bogotá',
};

/** Municipio de la lista que corresponde a un texto escrito a mano, o null. Solo para mostrar. */
export function encontrarMunicipio(texto: string | null | undefined): Municipio | null {
  const clave = claveMunicipio(texto ?? '');
  if (!clave) return null;
  const directo = MUNICIPIOS.find(item => item.clave === clave);
  if (directo) return directo;
  const alias = ALIAS[clave];
  return alias ? MUNICIPIOS.find(item => item.nombre === alias) ?? null : null;
}

/** Valor del selector para un texto guardado: nombre canónico, o OTRO_MUNICIPIO si no está en la lista. */
export function valorSelector(texto: string): string {
  if (!texto.trim()) return '';
  return encontrarMunicipio(texto)?.nombre ?? OTRO_MUNICIPIO;
}

/**
 * Valor guardado: el canónico si se eligió de la lista; el texto recortado si es «Otro…».
 * Nunca lanza ni devuelve vacío por sí mismo: sin elección usa el defecto.
 */
export function municipioFinal(seleccion: string, otro: string, porDefecto = MUNICIPIO_POR_DEFECTO): string {
  if (seleccion === OTRO_MUNICIPIO) return otro.trim() || porDefecto;
  return seleccion.trim() || porDefecto;
}

/**
 * Municipio inicial al crear una tienda: el último usado en el celular; si no hay,
 * el más frecuente entre las tiendas de la ruta; si no, Bogotá.
 */
export function municipioInicial(ultimoUsado: string | null | undefined, tiendasRuta: readonly { municipality: string }[]): string {
  const ultimo = (ultimoUsado ?? '').trim();
  if (ultimo) return ultimo;
  const cuenta = new Map<string, { texto: string; n: number }>();
  for (const tienda of tiendasRuta) {
    const texto = tienda.municipality.trim();
    if (!texto) continue;
    const clave = claveMunicipio(texto);
    const actual = cuenta.get(clave);
    if (actual) actual.n += 1; else cuenta.set(clave, { texto, n: 1 });
  }
  let mejor: { texto: string; n: number } | null = null;
  for (const item of cuenta.values()) if (!mejor || item.n > mejor.n) mejor = item;
  return mejor?.texto ?? MUNICIPIO_POR_DEFECTO;
}

export const CLAVE_ULTIMO_MUNICIPIO = 'cashflow.ultimoMunicipio';
