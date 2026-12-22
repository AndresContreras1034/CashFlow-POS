/**
 * Municipios de la ruta. El cliente no tiene una columna «municipio»: va al final de la
 * dirección («Calle 4 #5-6, La Mesa»), que es texto y llega tal cual al celular. Esta
 * utilidad es la única fuente de nombres canónicos y de la lectura/escritura de ese último tramo.
 */

export interface Municipio {
  /** Nombre canónico, el que se guarda en la dirección. */
  nombre: string;
  departamento: string;
  /** Otras formas de escribirlo (se comparan sin tildes ni mayúsculas). */
  alias: string[];
  /** Vecino de la misma ruta que el usuario no citó: se ofrece aparte. */
  sugerido?: boolean;
}

export const MUNICIPIOS_BASE: readonly Municipio[] = [
  { nombre: 'Bogotá', departamento: 'Bogotá D.C.', alias: ['bogota d.c.', 'bogota dc', 'bogota d c', 'santafe de bogota'] },
  { nombre: 'Girardot', departamento: 'Cundinamarca', alias: [] },
  { nombre: 'Melgar', departamento: 'Tolima', alias: [] },
  { nombre: 'Tocaima', departamento: 'Cundinamarca', alias: [] },
  { nombre: 'Apulo', departamento: 'Cundinamarca', alias: ['rafael reyes'] },
  { nombre: 'La Mesa', departamento: 'Cundinamarca', alias: ['lamesa'] },
  { nombre: 'Tena', departamento: 'Cundinamarca', alias: [] },
  { nombre: 'Mesitas del Colegio', departamento: 'Cundinamarca', alias: ['mesitas', 'el colegio', 'mesitas de colegio'] },
  { nombre: 'San Antonio del Tequendama', departamento: 'Cundinamarca', alias: ['san antonio', 'san antonio tequendama'] },
  { nombre: 'Anapoima', departamento: 'Cundinamarca', alias: [], sugerido: true },
  { nombre: 'Agua de Dios', departamento: 'Cundinamarca', alias: [], sugerido: true },
  { nombre: 'Ricaurte', departamento: 'Cundinamarca', alias: [], sugerido: true },
];

/** Valor por defecto de una tienda nueva cuando todavía no se ha usado ninguno. */
export const MUNICIPIO_POR_DEFECTO = 'Bogotá';

/** Departamentos y país: se ignoran al final de una dirección. */
const COLA_IGNORADA = ['cundinamarca', 'tolima', 'colombia', 'd.c.', 'dc', 'd.c', 'distrito capital'];

const EXTRAS_KEY = 'cashflow.municipios.extra';
const ULTIMO_KEY = 'cashflow.municipio.ultimo';

export const sinTildes = (texto: string): string =>
  texto.normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Clave de comparación: sin tildes, minúsculas, sin espacios repetidos ni puntos sueltos al borde. */
export const clave = (texto: string): string =>
  sinTildes(texto).toLowerCase().replace(/\s+/g, ' ').trim();

const esCola = (parte: string): boolean => COLA_IGNORADA.includes(clave(parte));

/** Nombre canónico (de la lista base o de `extras`) o `null` si no es conocido. */
export function canonizar(texto: string | null | undefined, extras: readonly string[] = []): string | null {
  const k = clave(texto ?? '');
  if (!k) return null;
  for (const m of MUNICIPIOS_BASE) {
    if (clave(m.nombre) === k || m.alias.some(a => clave(a) === k)) return m.nombre;
  }
  for (const extra of extras) {
    if (clave(extra) === k) return extra.trim();
  }
  return null;
}

/** Lista que ve el usuario: la base y los que él haya añadido (sin repetidos). */
export function listaMunicipios(extras: readonly string[] = []): string[] {
  const nombres = MUNICIPIOS_BASE.map(m => m.nombre);
  for (const extra of extras) {
    if (!canonizar(extra, nombres)) nombres.push(extra.trim());
  }
  return nombres;
}

export interface DireccionPartida {
  /** Dirección sin el municipio (puede ser ''). */
  calle: string;
  /** Municipio canónico, o el texto tal cual si no se reconoce, o `null` si la dirección no lo trae. */
  municipio: string | null;
  /** `true` si `municipio` está en la lista (base o extras). */
  conocido: boolean;
}

const partes = (direccion: string | null | undefined): string[] =>
  (direccion ?? '').split(',').map(p => p.trim()).filter(Boolean);

/** Separa «calle, municipio[, departamento]». No inventa nada: sin coma ni nombre conocido, `municipio` es `null`. */
export function partirDireccion(direccion: string | null | undefined, extras: readonly string[] = []): DireccionPartida {
  const todas = partes(direccion);
  if (todas.length === 0) return { calle: '', municipio: null, conocido: false };

  // Último tramo conocido, saltando departamento/país al final.
  let fin = todas.length;
  while (fin > 0 && esCola(todas[fin - 1])) fin -= 1;
  const utiles = todas.slice(0, fin);
  if (utiles.length === 0) return { calle: '', municipio: null, conocido: false };

  const ultimo = utiles[utiles.length - 1];
  const canon = canonizar(ultimo, extras);
  if (canon) return { calle: utiles.slice(0, -1).join(', '), municipio: canon, conocido: true };
  if (utiles.length > 1) return { calle: utiles.slice(0, -1).join(', '), municipio: ultimo, conocido: false };
  return { calle: utiles.join(', '), municipio: null, conocido: false };
}

/** Une calle y municipio con el mismo formato que ya usaban las direcciones («calle, Municipio»). */
export function componerDireccion(calle: string, municipio: string | null | undefined): string {
  const c = calle.trim();
  const m = (municipio ?? '').trim();
  if (c && m) return `${c}, ${m}`;
  return c || m;
}

/** Municipio para agrupar/filtrar: canónico si se reconoce, el texto escrito si no, o `null`. */
export function municipioDeDireccion(direccion: string | null | undefined, extras: readonly string[] = []): string | null {
  return partirDireccion(direccion, extras).municipio;
}

// ── Persistencia local (por equipo, sin migración) ──────────────────────────────────────────

export function cargarExtras(): string[] {
  try {
    const crudo = localStorage.getItem(EXTRAS_KEY);
    const dato: unknown = crudo ? JSON.parse(crudo) : [];
    return Array.isArray(dato) ? dato.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
  } catch {
    return [];
  }
}

/** Añade un municipio a la lista del usuario. Devuelve el canónico que quedó (o el mismo si ya existía). */
export function agregarExtra(nombre: string): string {
  const limpio = nombre.trim().replace(/\s+/g, ' ');
  const extras = cargarExtras();
  const existente = canonizar(limpio, extras);
  if (existente || !limpio) return existente ?? limpio;
  try {
    localStorage.setItem(EXTRAS_KEY, JSON.stringify([...extras, limpio]));
  } catch { /* sin almacenamiento: se usa solo en esta sesión */ }
  return limpio;
}

/** Último municipio elegido al crear una tienda; si no hay (o ya no es válido), el valor por defecto. */
export function municipioInicial(extras: readonly string[] = cargarExtras()): string {
  try {
    return canonizar(localStorage.getItem(ULTIMO_KEY), extras) ?? MUNICIPIO_POR_DEFECTO;
  } catch {
    return MUNICIPIO_POR_DEFECTO;
  }
}

export function recordarMunicipio(nombre: string): void {
  try {
    if (nombre.trim()) localStorage.setItem(ULTIMO_KEY, nombre.trim());
  } catch { /* opcional */ }
}

// ── Unificar municipios (acción explícita, con vista previa) ────────────────────────────────

export interface CambioMunicipio {
  id: number;
  antes: string;
  despues: string;
}

/**
 * Direcciones cuyo municipio se escribió distinto del canónico («melgar », «Mesitas»).
 * Solo propone cambios; nunca toca las que no tienen municipio ni las de municipios desconocidos.
 */
export function planUnificar(
  clientes: ReadonlyArray<{ id: number; address: string | null }>,
  extras: readonly string[] = [],
): CambioMunicipio[] {
  const cambios: CambioMunicipio[] = [];
  for (const cliente of clientes) {
    const original = cliente.address ?? '';
    if (!original.trim()) continue;
    const p = partirDireccion(original, extras);
    if (!p.conocido || p.municipio === null) continue;
    const despues = componerDireccion(p.calle, p.municipio);
    if (despues !== original) cambios.push({ id: cliente.id, antes: original, despues });
  }
  return cambios;
}

// ── Lógica del formulario de tienda (pura, para probarla sin pantalla) ────────────────────

/** Valor del selector para «Otro…». */
export const OTRO = '__otro__';
/** Valor del selector para «sin municipio» (no obligatorio). */
export const SIN_ELEGIR = '';

export interface EstadoDireccion {
  calle: string;
  /** Un nombre de la lista, `OTRO` o `SIN_ELEGIR`. */
  seleccion: string;
  /** Texto escrito cuando `seleccion === OTRO`. */
  otro: string;
}

/**
 * Estado inicial del formulario. Tienda nueva: el último municipio usado, o Bogotá.
 * Tienda existente: lo que ya tiene; si no trae municipio queda «sin elegir» (no se inventa uno).
 */
export function estadoInicial(
  direccion: string | null | undefined,
  nueva: boolean,
  extras: readonly string[] = [],
): EstadoDireccion {
  if (nueva && !(direccion ?? '').trim()) return { calle: '', seleccion: municipioInicial(extras), otro: '' };
  const p = partirDireccion(direccion, extras);
  if (p.municipio === null) return { calle: p.calle || (direccion ?? '').trim(), seleccion: SIN_ELEGIR, otro: '' };
  if (p.conocido) return { calle: p.calle, seleccion: p.municipio, otro: '' };
  return { calle: p.calle, seleccion: OTRO, otro: p.municipio };
}

export interface ResultadoDireccion {
  direccion: string | null;
  /** Municipio que quedó (canónico), o `null`. */
  municipio: string | null;
  /** `true` si es uno que no está en la lista y se puede ofrecer añadirlo. */
  esNuevo: boolean;
  error?: string;
}

/** Arma la dirección a guardar. Nunca bloquea por municipio vacío; solo avisa de contradicciones. */
export function resolverDireccion(estado: EstadoDireccion, extras: readonly string[] = []): ResultadoDireccion {
  let municipio: string | null = null;
  let esNuevo = false;
  if (estado.seleccion === OTRO) {
    const texto = estado.otro.trim().replace(/\s+/g, ' ');
    if (texto) {
      municipio = canonizar(texto, extras);
      if (!municipio) { municipio = texto; esNuevo = true; }
    }
  } else if (estado.seleccion !== SIN_ELEGIR) {
    municipio = canonizar(estado.seleccion, extras) ?? estado.seleccion;
  }

  let calle = estado.calle.trim();
  // La calle ya trae un municipio escrito a mano: no se duplica ni se contradice.
  const dentro = partirDireccion(calle, extras);
  if (dentro.conocido && dentro.municipio) {
    if (municipio === null || municipio === dentro.municipio) {
      municipio = dentro.municipio;
      calle = dentro.calle;
    } else {
      return {
        direccion: null, municipio, esNuevo,
        error: `La dirección ya termina en «${dentro.municipio}», pero elegiste «${municipio}». Quita uno de los dos.`,
      };
    }
  }
  const direccion = componerDireccion(calle, municipio);
  return { direccion: direccion === '' ? null : direccion, municipio, esNuevo };
}
