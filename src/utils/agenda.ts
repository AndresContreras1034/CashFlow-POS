/**
 * Agenda semanal por trabajador (backlog por día) que publica la oficina en `agenda.json`.
 * Se trata como DATO no confiable: se valida el tipo y el tamaño de cada campo y los textos
 * se muestran siempre como texto plano (React los escapa; nunca se interpretan).
 * Contrato: `docs/AGENDA-TRABAJADORES.md`.
 */
import { bogotaDate } from './mobileWorkday';
import { addDays, weekStart } from './weekReport';
import { parseReturnValidations, type ReturnValidation } from './returnValidations';
import { parseSaleEditDecisions } from './saleEdit';
import { parseCapabilities, type PcCapabilities } from './pcCapabilities';
import { parseDeliveryResultStates, type DeliveryResultState } from './deliveryStates';
import type { SaleEditDecision } from '../types/workforce';

export type AgendaRole = 'seller' | 'deliverer';
/** ROL-04: lo que hace la persona un día. `AgendaRole` (la etiqueta base de siempre) no se amplía. */
export type DayRole = AgendaRole | 'both';
export type AgendaKind = 'visit' | 'task' | 'delivery';

/** Un renglón del pedido de una entrega (QOE-10, capacidad `deliveryDetail`). Cantidades enteras; las fracciones van en milésimas. */
export interface AgendaLine {
  lineId: string;
  productId?: string;
  name: string;
  /** Unidades enteras del renglón (1..1 000 000; 0 solo si trae `quantityMilli`, p. ej. media unidad). */
  quantity: number;
  /** Exacto en milésimas; solo viaja si el pedido no es un número entero de unidades. */
  quantityMilli?: number;
}

export interface AgendaEntry {
  id: string;
  kind: AgendaKind;
  storeId?: string;
  storeName?: string;
  text?: string;
  saleId?: string;
  saleRef?: string;
  /** Monto a cobrar, en centavos. */
  amountDue?: number;
  /** Fiado que se cobra al entregar: lo cobrado se anota como abono. */
  creditId?: string;
  position: number;
  /** QOE-10 (solo entregas, solo si el PC los publica): renglones del pedido. Ausente = no hay detalle. */
  items?: AgendaLine[];
  /** Cuántos renglones no se pudieron leer (se omitieron); con alguno el pedido no admite entrega parcial. */
  itemsInvalid?: number;
  /** El pedido tiene más renglones de los que caben: se muestra el aviso y no se admite entrega parcial. */
  itemsTruncated?: true;
  /** Teléfono ya limpio (`+` opcional y solo dígitos). */
  phone?: string;
  address?: string;
  /** Siempre juntas: o vienen las dos o ninguna. */
  latitude?: number;
  longitude?: number;
}

export interface Agenda {
  version: 1;
  workerId: string;
  role: AgendaRole;
  updatedAt: string;
  /** ROL-04 (solo con la capacidad `rolePerDay`): rol de cada día '1'..'7'; el día que falta usa `role`. */
  dayRoles?: Partial<Record<string, DayRole>>;
  /** '1' = lunes … '7' = domingo. */
  weeks: Record<string, AgendaEntry[]>;
  /** Decisiones del PC sobre devoluciones declaradas; se aplican a los informes y no se guardan con la agenda. */
  returnValidations?: ReturnValidation[];
  /** Decisiones del PC sobre las ediciones de ventas; se aplican a `sale_edits` y no se guardan con la agenda. */
  saleEditDecisions?: SaleEditDecision[];
  /** Entregas que el PC no pudo guardar (`rejected`) o ya resolvió (`resolved`); se guardan aparte y no con la agenda (H-05). */
  deliveryResultStates?: DeliveryResultState[];
  /** Lo que el PC dice entender (`docs/CONTRATO-CAPACIDADES.md`); ausente = PC viejo = todo apagado. Se guarda aparte. */
  capabilities?: PcCapabilities;
  /**
   * Relé automático: el PC trae el código `CFP1.…` para que el celular se vincule solo (capacidad `relayAutoLink`).
   * Es un secreto de un solo uso: se canjea y NO se guarda (ni con la agenda ni en claro).
   */
  relay?: AgendaRelay;
}

export interface AgendaRelay { url: string; linkCode: string }

const MAX_LINK_CODE = 4096;
/** `relay: { url, link_code }` del PC; cualquier cosa rara = sin relé (nunca tumba la agenda). */
function parseRelay(raw: unknown): AgendaRelay | undefined {
  if (!isRecord(raw)) return undefined;
  const { url, link_code: code } = raw;
  if (typeof url !== 'string' || typeof code !== 'string') return undefined;
  if (url.length > 300 || code.length > MAX_LINK_CODE || !/CFP1\./i.test(code)) return undefined;
  return { url, linkCode: code };
}

export const AGENDA_FILE = 'agenda.json';
export const MAX_AGENDA_BYTES = 512 * 1024;
export const MAX_ENTRIES_PER_DAY = 200;
export const MAX_ENTRIES_TOTAL = 1000;
const LIMITS = { id: 64, storeId: 64, storeName: 120, text: 500, saleId: 64, saleRef: 60, workerId: 64 } as const;
const MAX_AMOUNT = 1_000_000_000_000;
/** Detalle de entrega (QOE-10). */
export const MAX_ITEMS_PER_DELIVERY = 60;
const MAX_LINE_QUANTITY = 1_000_000;
const MAX_LINE_MILLI = 1_000_000_000;
const LINE_LIMITS = { lineId: 64, productId: 64, name: 120 } as const;
const MAX_ADDRESS = 200;
const DAYS = ['1', '2', '3', '4', '5', '6', '7'] as const;
const KINDS: readonly AgendaKind[] = ['visit', 'task', 'delivery'];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.trim() !== '' && value.length <= max ? value.trim() : undefined;
/** Quita caracteres de control (no se ve nada raro ni se cuelan saltos). */
// eslint-disable-next-line no-control-regex
const clean = (value: string): string => value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

/** `dayRoles` del PC: solo claves '1'..'7' con valor conocido; lo demás se ignora (nunca tumba la agenda). Nada válido = `undefined`. */
function parseDayRoles(raw: unknown): Partial<Record<string, DayRole>> | undefined {
  if (!isRecord(raw)) return undefined;
  const roles: Partial<Record<string, DayRole>> = {};
  for (const day of DAYS) {
    if (!Object.prototype.hasOwnProperty.call(raw, day)) continue;
    const value = raw[day];
    if (value === 'seller' || value === 'deliverer' || value === 'both') roles[day] = value;
  }
  return Object.keys(roles).length > 0 ? roles : undefined;
}

export class AgendaError extends Error {}

/** Un renglón del pedido; cualquier cosa rara = `null` (el renglón se omite, la entrega sigue). */
function parseLine(raw: unknown): AgendaLine | null {
  if (!isRecord(raw)) return null;
  const lineId = text(raw.lineId, LINE_LIMITS.lineId);
  const rawName = text(raw.name, LINE_LIMITS.name);
  const name = rawName === undefined ? '' : clean(rawName);
  if (!lineId || !name) return null;
  const { quantity, quantityMilli, productId: rawProduct } = raw;
  if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 0 || quantity > MAX_LINE_QUANTITY) return null;
  const line: AgendaLine = { lineId, name, quantity };
  const productId = text(rawProduct, LINE_LIMITS.productId);
  if (productId) line.productId = productId;
  if (quantityMilli !== undefined && quantityMilli !== null) {
    if (typeof quantityMilli !== 'number' || !Number.isSafeInteger(quantityMilli) || quantityMilli < 1 || quantityMilli > MAX_LINE_MILLI) return null;
    // Un número entero de unidades no necesita milésimas: se descarta el campo, la cantidad manda.
    if (quantityMilli % 1000 !== 0) line.quantityMilli = quantityMilli;
  }
  // Cantidad entera 0 solo es posible con una fracción (p. ej. 0,5 kg): sin ella el renglón no dice nada.
  if (quantity === 0 && line.quantityMilli === undefined) return null;
  return line;
}

/** Teléfono de formato libre → `+` opcional y 7..20 dígitos; si no se puede, `undefined` (sin botón Llamar). */
export function cleanPhone(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 40) return undefined;
  const digits = value.replace(/[\s\-().]/g, '');
  return /^\+?\d{7,20}$/.test(digits) ? digits : undefined;
}

/** Campos de detalle de una entrega: todos opcionales; lo roto se descarta sin tumbar la entrada ni el resto. */
function parseDeliveryDetail(raw: Record<string, unknown>, entry: AgendaEntry): void {
  const phone = cleanPhone(raw.phone);
  if (phone) entry.phone = phone;
  const address = text(raw.address, MAX_ADDRESS);
  if (address) entry.address = clean(address);
  const { latitude, longitude } = raw;
  if (typeof latitude === 'number' && typeof longitude === 'number' && Number.isFinite(latitude) && Number.isFinite(longitude)
    && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180) {
    entry.latitude = latitude;
    entry.longitude = longitude;
  }
  if (Array.isArray(raw.items)) {
    const lines: AgendaLine[] = [];
    const seen = new Set<string>();
    let invalid = 0;
    const truncated = raw.itemsTruncated === true || raw.items.length > MAX_ITEMS_PER_DELIVERY;
    for (const candidate of raw.items.slice(0, MAX_ITEMS_PER_DELIVERY)) {
      const line = parseLine(candidate);
      if (!line || seen.has(line.lineId)) { invalid += 1; continue; }
      seen.add(line.lineId);
      lines.push(line);
    }
    if (lines.length > 0) entry.items = lines;
    if (invalid > 0) entry.itemsInvalid = invalid;
    if (truncated) entry.itemsTruncated = true;
  } else if (raw.itemsTruncated === true) {
    entry.itemsTruncated = true;
  }
}

function parseEntry(raw: unknown): AgendaEntry | null {
  if (!isRecord(raw)) return null;
  const id = text(raw.id, LIMITS.id);
  const kind = KINDS.find(item => item === raw.kind);
  if (!id || !kind) return null;
  if (!Number.isSafeInteger(raw.position) || (raw.position as number) < 0 || (raw.position as number) > 100_000) return null;
  const optional = (field: 'storeId' | 'storeName' | 'text' | 'saleId' | 'saleRef') => {
    if (raw[field] === undefined || raw[field] === null) return undefined;
    const value = text(raw[field], LIMITS[field]);
    if (value === undefined) throw new AgendaError('campo inválido');
    return clean(value);
  };
  try {
    const entry: AgendaEntry = { id, kind, position: raw.position as number };
    const storeId = optional('storeId'); if (storeId) entry.storeId = storeId;
    const storeName = optional('storeName'); if (storeName) entry.storeName = storeName;
    const body = optional('text'); if (body) entry.text = body;
    const saleId = optional('saleId'); if (saleId) entry.saleId = saleId;
    const saleRef = optional('saleRef'); if (saleRef) entry.saleRef = saleRef;
    if (raw.amountDue !== undefined && raw.amountDue !== null) {
      if (!Number.isSafeInteger(raw.amountDue) || (raw.amountDue as number) < 0 || (raw.amountDue as number) > MAX_AMOUNT) return null;
      entry.amountDue = raw.amountDue as number;
    }
    // Cada tipo necesita lo mínimo para poder mostrarse sin inventar nada.
    if (kind === 'visit' && !entry.storeId && !entry.storeName) return null;
    if (kind === 'task' && !entry.text) return null;
    if (kind === 'delivery' && !entry.saleId) return null;
    if (kind === 'delivery') parseDeliveryDetail(raw, entry);
    if (kind === 'delivery' && typeof raw.creditId === 'string' && raw.creditId.length <= 100) entry.creditId = raw.creditId;
    return entry;
  } catch {
    return null;
  }
}

export interface ParsedAgenda {
  agenda: Agenda;
  /** Entradas dañadas o repetidas que se omitieron (H-21: se le dice al vendedor). */
  skipped: number;
  /** Entradas válidas que sobraron sobre el máximo por día / total y no se guardaron (H-21: no se rechaza toda la agenda). */
  trimmed: number;
}

/**
 * Valida el texto de `agenda.json`. Lanza `AgendaError` (mensaje en español) si el archivo no sirve;
 * una entrada dañada se omite y se cuenta en `skipped` (no tumba el resto de la agenda).
 */
export function parseAgenda(content: string, expectedWorkerId?: string): ParsedAgenda {
  if (content.length > MAX_AGENDA_BYTES) throw new AgendaError('El archivo de agenda es demasiado grande.');
  let raw: unknown;
  try { raw = JSON.parse(content); } catch { throw new AgendaError('El archivo de agenda no es un JSON válido.'); }
  if (!isRecord(raw)) throw new AgendaError('El archivo de agenda no tiene el formato esperado.');
  if (raw.version !== 1) throw new AgendaError('La agenda es de una versión que esta app no entiende; actualiza la app.');
  const workerId = text(raw.workerId, LIMITS.workerId);
  if (!workerId) throw new AgendaError('La agenda no indica de qué trabajador es.');
  if (expectedWorkerId !== undefined && workerId !== expectedWorkerId) throw new AgendaError('La agenda es de otro trabajador.');
  if (raw.role !== 'seller' && raw.role !== 'deliverer') throw new AgendaError('La agenda no indica si eres vendedor o entregador.');
  const updatedAt = typeof raw.updatedAt === 'string' && Number.isFinite(Date.parse(raw.updatedAt)) ? raw.updatedAt : null;
  if (!updatedAt) throw new AgendaError('La agenda no trae fecha de actualización válida.');
  if (!isRecord(raw.weeks)) throw new AgendaError('La agenda no trae los días de la semana.');

  const weeks: Record<string, AgendaEntry[]> = {};
  let skipped = 0;
  let trimmed = 0;
  let total = 0;
  for (const day of DAYS) {
    const list = raw.weeks[day];
    if (list === undefined) { weeks[day] = []; continue; }
    if (!Array.isArray(list)) throw new AgendaError(`El día ${day} de la agenda no es una lista.`);
    const seen = new Set<string>();
    weeks[day] = [];
    for (const item of list) {
      const entry = parseEntry(item);
      // Mismo id dos veces el mismo día: se queda el primero (no se duplica).
      if (!entry || seen.has(entry.id)) { skipped += 1; continue; }
      seen.add(entry.id);
      weeks[day].push(entry);
    }
    // Pasarse del máximo NO tumba la agenda (antes se rechazaba entera y el vendedor seguía con la vieja sin saberlo):
    // se queda con las primeras por posición y se cuenta lo que sobró para avisarlo.
    const room = Math.max(0, Math.min(MAX_ENTRIES_PER_DAY, MAX_ENTRIES_TOTAL - total));
    const valid = weeks[day].length;
    if (valid > room) {
      weeks[day] = sortEntries(weeks[day]).slice(0, room);
      trimmed += valid - room;
    }
    total += weeks[day].length;
  }
  const returnValidations = parseReturnValidations(raw.returnValidations);
  const saleEditDecisions = parseSaleEditDecisions(raw.saleEditDecisions);
  const deliveryStates = parseDeliveryResultStates(raw.deliveryResultStates);
  const dayRoles = parseDayRoles(raw.dayRoles);
  return {
    agenda: { version: 1, workerId, role: raw.role, updatedAt, weeks, ...(dayRoles ? { dayRoles } : {}), ...(returnValidations.length > 0 ? { returnValidations } : {}),
      ...(saleEditDecisions.length > 0 ? { saleEditDecisions } : {}),
      ...(deliveryStates.states.length > 0 ? { deliveryResultStates: deliveryStates.states } : {}),
      ...(raw.capabilities !== undefined ? { capabilities: parseCapabilities(raw.capabilities) } : {}),
      ...(parseRelay(raw.relay) ? { relay: parseRelay(raw.relay) } : {}) },
    skipped, trimmed,
  };
}

// ---------- Días ----------

/** 1 = lunes … 7 = domingo para un día «AAAA-MM-DD» de Colombia (sin pasar por el huso del equipo). */
export function weekdayNumber(day: string): number {
  const [year, month, date] = day.split('-').map(Number);
  return ((new Date(Date.UTC(year, month - 1, date)).getUTCDay() + 6) % 7) + 1;
}

export const sortEntries = (entries: readonly AgendaEntry[]): AgendaEntry[] =>
  [...entries].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));

export const entriesOfDay = (agenda: Agenda, day: string): AgendaEntry[] =>
  sortEntries(agenda.weeks[String(weekdayNumber(day))] ?? []);

export const countEntries = (agenda: Agenda): number =>
  Object.values(agenda.weeks).reduce((sum, list) => sum + list.length, 0);

// ---------- Vista: hoy / atrasado / mañana ----------

export interface AgendaItem { entry: AgendaEntry; day: string; done: boolean }

/** Lo que la pantalla necesita saber de lo ya hecho. */
export interface AgendaProgress {
  visitDone(day: string, storeId: string | undefined, storeName: string | undefined): boolean;
  taskDone(entryId: string, day: string): boolean;
  /** Entrega con resultado (entregada, o no entregada ese mismo día). */
  deliveryDone(saleId: string, day: string): boolean;
}

export function itemsOfDay(agenda: Agenda, day: string, today: string, progress: AgendaProgress): AgendaItem[] {
  // El PC publica las entregas de hoy en adelante: en un día anterior a la publicación, ese día de la
  // semana ya es el de la semana que viene y no se muestra (ni se deja marcar) como atrasado.
  const nextWeek = day < bogotaDate(agenda.updatedAt);
  return entriesOfDay(agenda, day).filter(entry => !(nextWeek && entry.kind === 'delivery')).map(entry => {
    let done = false;
    // Un día futuro no puede estar hecho todavía.
    if (day <= today) {
      if (entry.kind === 'visit') done = progress.visitDone(day, entry.storeId, entry.storeName);
      else if (entry.kind === 'task') done = progress.taskDone(entry.id, day);
      else done = progress.deliveryDone(entry.saleId as string, day);
    }
    return { entry, day, done };
  });
}

export interface AgendaView {
  today: AgendaItem[];
  /** Visitas y entregas de días anteriores de esta semana sin cumplir, desde que llegó la agenda. */
  overdue: AgendaItem[];
  /** Vista previa del día siguiente (el domingo, el lunes siguiente). */
  tomorrow: AgendaItem[];
  tomorrowDay: string;
}

/**
 * Un cliente puede salir en varios días: cada día es independiente y no se deduplica.
 * `sinceDay`: primer día en que este celular tuvo agenda; nada anterior se reclama como atrasado.
 */
export function buildAgendaView(agenda: Agenda, today: string, progress: AgendaProgress, sinceDay: string = today): AgendaView {
  const monday = weekStart(today);
  const overdue: AgendaItem[] = [];
  // Lo del sábado que nadie marcó se sigue viendo el lunes aunque el PC no haya publicado de nuevo: solo
  // entregas, y solo de días que la agenda publicada ya cubría (los 6 anteriores como mucho).
  const published = bogotaDate(agenda.updatedAt);
  let earlier = addDays(today, -6);
  if (published > earlier) earlier = published;
  for (let day = earlier; day < monday; day = addDays(day, 1)) {
    if (day < sinceDay) continue;
    overdue.push(...itemsOfDay(agenda, day, today, progress).filter(item => !item.done && item.entry.kind === 'delivery'));
  }
  for (let day = monday; day < today; day = addDays(day, 1)) {
    if (day < sinceDay) continue;
    overdue.push(...itemsOfDay(agenda, day, today, progress).filter(item => !item.done && item.entry.kind !== 'task'));
  }
  const tomorrowDay = addDays(today, 1);
  return {
    today: itemsOfDay(agenda, today, today, progress),
    overdue,
    tomorrow: itemsOfDay(agenda, tomorrowDay, today, progress),
    tomorrowDay,
  };
}

/** Un día se marca igual en toda la semana que lo contiene. */
export const DAY_NAMES = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'] as const;
export const dayName = (day: string): string => DAY_NAMES[weekdayNumber(day) - 1];

// ---------- Progreso a partir de lo ya registrado en el celular ----------

export interface ProgressData {
  /** Tiendas con venta o informe de visita, como `día|tienda`. */
  visitMarks: ReadonlySet<string>;
  /** Pendientes de texto hechos, como `idDeEntrada|día`. */
  taskMarks: ReadonlySet<string>;
  deliveries: readonly { saleId: string; status: 'delivered' | 'not_delivered'; entryDay: string; partial?: boolean }[];
}

export const visitMark = (day: string, storeId: string): string => `${day}|${storeId}`;
export const taskMark = (entryId: string, day: string): string => `${entryId}|${day}`;

export function makeProgress(data: ProgressData): AgendaProgress {
  return {
    visitDone: (day, storeId) => storeId !== undefined && data.visitMarks.has(visitMark(day, storeId)),
    taskDone: (entryId, day) => data.taskMarks.has(taskMark(entryId, day)),
    // Entregada vale para todos los días; «no entregada» solo cierra el día en que se anotó.
    deliveryDone: (saleId, day) => data.deliveries.some(result =>
      result.saleId === saleId
        && (result.entryDay === day || (result.status === 'delivered' && (!result.partial || day < result.entryDay)))),
  };
}
