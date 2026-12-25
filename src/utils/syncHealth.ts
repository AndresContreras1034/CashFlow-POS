/**
 * «Estado de sincronización» (PC): semáforo y textos en lenguaje claro, a partir de datos que YA existen
 * (`drive_sync_status`, `relay_status`, jornadas recibidas, ventas/resultados por resolver, ediciones, inventario).
 * Funciones puras: no leen nada por su cuenta. Lo que no llega se muestra «no disponible», nunca se inventa.
 */

export type Light = 'green' | 'amber' | 'red' | 'grey';
export type SyncSection = 'sync' | 'pending' | 'saleEdits';

/** Un dato que el backend aún no entrega. */
export const NOT_AVAILABLE = 'no disponible';
export const STORAGE_WARN_RATIO = 0.7;
export const STORAGE_CRITICAL_RATIO = 0.9;
/** El PC revisa cada ~30 s: más de 15 min sin ciclo es aviso, más de 60 min es problema. */
export const CYCLE_AMBER_MIN = 15;
export const CYCLE_RED_MIN = 60;
/** Días laborables sin jornada de un vendedor antes de avisar. */
export const WORKDAY_GAP_DAYS = 2;

const RANK: Record<Light, number> = { grey: 0, green: 1, amber: 2, red: 3 };

export function worstLight(lights: Light[]): Light {
  const real = lights.filter(light => light !== 'grey');
  if (real.length === 0) return 'grey';
  return real.reduce((worst, light) => (RANK[light] > RANK[worst] ? light : worst));
}

export const LIGHT_LABEL: Record<Light, string> = {
  green: 'Todo bien', amber: 'Por revisar', red: 'Requiere atención', grey: 'Sin datos',
};

export interface DriveInput {
  remoteUrl: string | null;
  transportMode: 'drive' | 'relay' | 'both';
  relayActive: boolean;
  lastCheckAt: string | null;
  lastError: string | null;
  lastPublishAt: string | null;
  lastPublishError: string | null;
  lastPublishSummary?: string | null;
  ready: number;
  errors: number;
  processed: number;
  rejected: number;
  unreadable: number;
}

export interface RelayInput {
  mode: 'drive' | 'relay' | 'both';
  enrolled: boolean;
  lastOkAt: string | null;
  lastError: string | null;
  pollsToday: number;
  pollCap: number;
  alerts: { code: string; level: 'critical' | 'warning' | 'info'; title: string; message: string }[];
  /** Aún no lo entrega el backend: si llega, se usa. */
  storageUsedRatio?: number | null;
  storageBytes?: number | null;
}

export interface InventoryInput {
  products: number;
  /** `generated_on` del inventario actual del PC (fecha). */
  generatedOn: string | null;
  skippedWithoutBarcode: number;
  /** Solo existen en el archivo ya publicado; el inventario en vivo no los trae. */
  snapshotSeq?: number | null;
  generatedAt?: string | null;
}

export interface WorkdayInput { workerId: string; deviceId: string; exportId: string; date: string; receivedOn: string | null }
export interface PendingSaleInput { deviceId: string; exportId: string; workerName: string; retryable: boolean }

export interface OverviewInput {
  now: number;
  /** Hoy en Bogotá, `AAAA-MM-DD`. */
  today: string;
  drive: DriveInput | null;
  relay: RelayInput | null;
  inventory: InventoryInput | null;
  workers: { id: string; name: string }[];
  workdays: WorkdayInput[];
  pendingSales: PendingSaleInput[];
  /** Resultados de entrega sin resolver. */
  deliveryRejections: { workerId: string }[];
  /** Ediciones por decidir (en revisión + huérfanas). */
  openEdits: { workerId: string | null }[];
  /** Lo que declara el PC; `null` = no se pudo leer (no hay comando que lo entregue a la pantalla). */
  capabilities: Record<string, number> | null;
  /** Lo que no se pudo leer («ventas por resolver»…). Con algo aquí, un vendedor no puede salir «Al día». */
  unread?: string[];
}

export interface Row {
  key: string;
  label: string;
  light: Light;
  summary: string;
  details: string[];
  /** Pantalla donde se resuelve, si hay algo que resolver. */
  goTo?: { section: SyncSection; label: string };
}

export interface PublicationInfo {
  /** «Publicado 11:00:15 · seq 42», o `null` si no hay hora de publicación. */
  line: string | null;
  /** Espacio previsto: hoy el celular no reporta el `snapshot_seq` aplicado, así que no se inventa un «3/5». */
  applied: string;
}

export interface StorageBar { pct: number; warn: boolean; critical: boolean; text: string }

export interface Overview {
  light: Light;
  headline: string;
  issueCount: number;
  channels: Row[];
  inventory: Row;
  /** ADM-11: confirmación visible de lo último publicado a los celulares. */
  publication: PublicationInfo;
  workers: Row[];
  capabilities: { key: string; label: string; state: 'on' | 'off' | 'unknown' }[];
  storage: StorageBar | null;
}

/** Explicaciones en lenguaje simple que acompañan a los números del panel «Canales». */
export const HELP_READY =
  'Qué es «jornadas nuevas por traer»: son los cierres de jornada que los celulares ya enviaron y el PC todavía no importa. '
  + 'Se traen solas en cada revisión; si el número no baja, mira si el canal tiene errores o avisos.';

export function helpPolls(cap: number): string {
  return `Qué son las «consultas»: cada vez que el PC pregunta al relé si hay mensajes nuevos cuenta una. El relé permite ${cap} al día `
    + '(una cada 30 segundos). Si se llega al tope el PC espera hasta mañana y las jornadas se traen más tarde, sin perderse.';
}

export const HELP_STORAGE =
  'Por qué no hay dato: el relé no informó cuánto espacio usa (relé de una versión anterior o sin respuesta reciente). '
  + 'No afecta la sincronización. Qué hacer: pídele a soporte que actualice el relé; mientras tanto no necesitas hacer nada.';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function minutesSince(iso: string | null, now: number): number | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? null : Math.max(0, Math.floor((now - at) / 60_000));
}

export function agoText(minutes: number | null): string {
  if (minutes === null) return 'nunca';
  if (minutes < 1) return 'hace un momento';
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `hace ${hours} h` : `hace ${Math.floor(hours / 24)} d`;
}

/** Barra de almacenamiento del relé; `null` si el backend no entrega el dato. */
export function storageBar(relay: Pick<RelayInput, 'storageUsedRatio' | 'storageBytes'> | null): StorageBar | null {
  const ratio = relay?.storageUsedRatio;
  if (ratio == null || !Number.isFinite(ratio) || ratio < 0) return null;
  const pct = Math.min(100, Math.round(ratio * 100));
  const critical = ratio >= STORAGE_CRITICAL_RATIO;
  const warn = ratio >= STORAGE_WARN_RATIO;
  const bytes = relay?.storageBytes != null && relay.storageBytes >= 0 ? ` (${(relay.storageBytes / 1_048_576).toFixed(1)} MB)` : '';
  const advice = critical ? ' · casi lleno: avisa a soporte' : warn ? ' · pasa del 70 %: conviene revisar' : '';
  return { pct, warn, critical, text: `Almacenamiento del relé: ${pct} %${bytes}${advice}` };
}

function cycleLight(minutes: number | null): Light {
  if (minutes === null || minutes > CYCLE_RED_MIN) return 'red';
  return minutes > CYCLE_AMBER_MIN ? 'amber' : 'green';
}

function driveRow(drive: DriveInput | null, now: number): Row {
  const base = { key: 'drive', label: 'Google Drive' };
  const used = drive != null && drive.remoteUrl != null && drive.transportMode !== 'relay';
  if (!drive || !used) {
    return { ...base, light: 'grey', summary: 'No se usa (el transporte elegido es otro).', details: [] };
  }
  const minutes = minutesSince(drive.lastCheckAt, now);
  const details = [
    `Último ciclo: ${agoText(minutes)}`,
    `Nuevas por traer: ${drive.ready} · Con error: ${drive.errors} · Procesadas: ${drive.processed} · Rechazadas (cuarentena): ${drive.rejected}`,
    HELP_READY,
  ];
  const lights: Light[] = [cycleLight(minutes)];
  if (drive.lastError) { lights.push('red'); details.push(`Último error: ${drive.lastError}`); }
  if (drive.lastPublishError) { lights.push('red'); details.push(`Error al publicar: ${drive.lastPublishError}`); }
  if (drive.errors > 0 || drive.rejected > 0) lights.push('amber');
  if (drive.ready > 0) lights.push('amber');
  const light = worstLight(lights);
  const summary = light === 'green' ? 'Funcionando: el PC revisa Drive con normalidad.'
    : drive.ready > 0 && light === 'amber' && drive.errors === 0 ? `Hay ${plural(drive.ready, 'jornada nueva', 'jornadas nuevas')} esperando traerse.`
    : light === 'red' ? 'Hay un problema con Drive: revisa el detalle.' : 'Funciona, pero hay cosas por revisar.';
  return { ...base, light, summary, details, goTo: light === 'green' ? undefined : { section: 'sync', label: 'Ir a Recepción de jornadas' } };
}

function relayRow(drive: DriveInput | null, relay: RelayInput | null, now: number): Row {
  const base = { key: 'relay', label: 'Relé en internet' };
  const used = drive?.relayActive === true;
  if (!used) return { ...base, light: 'grey', summary: 'No se usa (el transporte elegido es otro o el PC no está registrado).', details: [] };
  const minutes = minutesSince(drive?.lastCheckAt ?? null, now);
  const details = [
    `Último ciclo: ${agoText(minutes)}`,
    `Nuevas por traer: ${drive!.ready} · Con error: ${drive!.errors}`,
    HELP_READY,
    `Mensajes ilegibles (no se pudieron abrir): ${drive!.unreadable}`,
  ];
  const lights: Light[] = [cycleLight(minutes)];
  if (drive!.unreadable > 0) lights.push('red');
  if (drive!.errors > 0) lights.push('amber');
  if (drive!.ready > 0) lights.push('amber');
  if (!relay) {
    details.push(`Detalle del relé (consultas, alertas, almacenamiento): ${NOT_AVAILABLE}`);
  } else {
    if (relay.lastOkAt) details.push(`Última respuesta correcta del relé: ${agoText(minutesSince(relay.lastOkAt, now))}`);
    if (relay.lastError) { lights.push('amber'); details.push(`Último error: ${relay.lastError}`); }
    if (relay.pollCap > 0) {
      details.push(`Consultas hoy: ${relay.pollsToday} de ${relay.pollCap}`);
      details.push(helpPolls(relay.pollCap));
      if (relay.pollsToday / relay.pollCap >= 0.8) lights.push('amber');
    }
    for (const alert of relay.alerts) {
      if (alert.level === 'critical') lights.push('red');
      else if (alert.level === 'warning') lights.push('amber');
      details.push(`${alert.level === 'info' ? 'Novedad' : 'Aviso'}: ${alert.title}`);
    }
    const bar = storageBar(relay);
    if (bar?.critical) lights.push('red'); else if (bar?.warn) lights.push('amber');
    if (!bar) {
      details.push(`Almacenamiento del relé: ${NOT_AVAILABLE}`);
      details.push(HELP_STORAGE);
    }
  }
  const light = worstLight(lights);
  const summary = drive!.unreadable > 0
    ? `${plural(drive!.unreadable, 'mensaje', 'mensajes')} que el PC no puede abrir: no se confirman y se reintentan.`
    : light === 'green' ? 'Funcionando: el PC revisa el relé con normalidad.'
    : light === 'red' ? 'Hay un problema con el relé: revisa el detalle.' : 'Funciona, pero hay cosas por revisar.';
  return { ...base, light, summary, details, goTo: light === 'green' ? undefined : { section: 'sync', label: 'Ir a Recepción de jornadas' } };
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** «Publicado HH:MM:SS · seq N» con la hora local; sin hora válida no hay línea. */
export function publicationInfo(input: OverviewInput): PublicationInfo {
  const applied = 'Aplicado por los celulares: sin dato (el celular aún no informa qué versión aplicó)';
  const at = input.drive?.lastPublishAt ? new Date(input.drive.lastPublishAt) : null;
  if (!at || Number.isNaN(at.getTime())) return { line: null, applied };
  const time = `${pad2(at.getHours())}:${pad2(at.getMinutes())}:${pad2(at.getSeconds())}`;
  const seq = input.inventory?.snapshotSeq;
  return { line: `Publicado ${time} · seq ${seq != null ? seq : '—'}`, applied };
}

function inventoryRow(input: OverviewInput): Row {
  const base = { key: 'inventory', label: 'Inventario publicado' };
  const { inventory, drive, now } = input;
  const details: string[] = [];
  const lights: Light[] = [];
  if (!inventory) {
    details.push(`Productos y fecha del inventario: ${NOT_AVAILABLE}`);
  } else {
    details.push(`Productos que recibe el celular: ${inventory.products}${inventory.generatedOn ? ` · generado el ${inventory.generatedOn}` : ''}`);
    details.push(`Número de versión (snapshot_seq): ${inventory.snapshotSeq != null ? inventory.snapshotSeq : `${NOT_AVAILABLE} (el PC no lo expone a la pantalla)`}`);
    if (inventory.skippedWithoutBarcode > 0) {
      lights.push('amber');
      details.push(`${plural(inventory.skippedWithoutBarcode, 'producto', 'productos')} sin código de barras no se envían al celular.`);
    }
  }
  const usesTransport = drive != null && (drive.relayActive || (drive.remoteUrl != null && drive.transportMode !== 'relay'));
  if (drive && usesTransport) {
    const minutes = minutesSince(drive.lastPublishAt, now);
    details.push(`Última publicación a los celulares: ${agoText(minutes)}${drive.lastPublishSummary ? ` · ${drive.lastPublishSummary}` : ''}`);
    if (minutes === null) lights.push('amber');
    else if (minutes > 60 * 36) lights.push('amber');
    if (drive.lastPublishError) lights.push('red');
  } else {
    details.push(`Última publicación a los celulares: ${NOT_AVAILABLE} (no hay transporte activo)`);
  }
  const light = lights.length === 0 && inventory ? (usesTransport ? 'green' : 'grey') : worstLight(lights.length ? lights : ['grey']);
  const summary = light === 'green' ? 'Los celulares reciben el inventario al día.'
    : light === 'red' ? 'Falló la última publicación del inventario.'
    : light === 'amber' ? 'El inventario publicado merece revisión (ver detalle).' : 'Sin información suficiente.';
  return { ...base, light, summary, details, goTo: light === 'green' || light === 'grey' ? undefined : { section: 'sync', label: 'Ir a Recepción de jornadas' } };
}

/** Días laborables (lunes a sábado) entre `from` y `to` sin contar `from`. */
export function workdaysBetween(from: string, to: string): number {
  const start = Date.parse(`${from}T12:00:00Z`);
  const end = Date.parse(`${to}T12:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return 0;
  let count = 0;
  for (let at = start + 86_400_000; at <= end; at += 86_400_000) if (new Date(at).getUTCDay() !== 0) count += 1;
  return count;
}

function workerRows(input: OverviewInput): Row[] {
  return input.workers.map(worker => {
    const mine = input.workdays.filter(day => day.workerId === worker.id);
    const devices = new Set(mine.map(day => day.deviceId));
    const last = mine.reduce<string | null>((best, day) => (best === null || day.date > best ? day.date : best), null);
    const pending = input.pendingSales.filter(sale =>
      devices.has(sale.deviceId) || (!devices.size && sale.workerName === worker.name));
    const partial = new Set(pending.filter(sale => sale.retryable).map(sale => sale.exportId));
    const rejected = new Set(pending.filter(sale => !sale.retryable).map(sale => sale.exportId));
    const results = input.deliveryRejections.filter(item => item.workerId === worker.id).length;
    const edits = input.openEdits.filter(item => item.workerId === worker.id).length;
    const details = [
      last ? `Última jornada recibida: ${last}` : 'Todavía no ha llegado ninguna jornada de este vendedor.',
      `Jornadas parciales (ventas por reintentar): ${partial.size} · con rechazos definitivos: ${rejected.size}`,
      `Ventas por resolver: ${pending.length}`,
      `Resultados de entrega por resolver: ${results}`,
      `Ediciones de ventas por decidir: ${edits}`,
    ];
    const lights: Light[] = [];
    if (rejected.size > 0) lights.push('red');
    if (partial.size > 0 || results > 0 || edits > 0) lights.push('amber');
    const gap = last ? workdaysBetween(last, input.today) : null;
    if (last === null) lights.push('amber');
    else if (gap !== null && gap > WORKDAY_GAP_DAYS) { lights.push('amber'); details.push(`Van ${plural(gap, 'día laborable', 'días laborables')} sin jornada.`); }
    // Un cero que en realidad es «no se pudo leer» no es una buena noticia.
    const unread = input.unread ?? [];
    const unknown = lights.length === 0 && unread.length > 0;
    if (unread.length > 0) { lights.push('amber'); details.push(`No se pudo leer: ${unread.join(', ')}. Estos números pueden estar incompletos.`); }
    const light = lights.length === 0 ? 'green' : worstLight(lights);
    const todo: string[] = [];
    if (pending.length > 0) todo.push(`${plural(pending.length, 'venta', 'ventas')} por resolver`);
    if (results > 0) todo.push(`${plural(results, 'resultado', 'resultados')} de entrega por resolver`);
    if (edits > 0) todo.push(`${plural(edits, 'edición', 'ediciones')} por decidir`);
    const summary = todo.length > 0 ? todo.join(' · ')
      : last === null ? 'Sin jornadas recibidas todavía.'
      : unknown ? 'No se pudo comprobar si tiene algo pendiente.'
      : light === 'green' ? 'Al día.' : 'Hace días que no llega su jornada.';
    const section: SyncSection | undefined = pending.length > 0 || results > 0 ? 'pending' : edits > 0 ? 'saleEdits' : light !== 'green' && !unknown ? 'sync' : undefined;
    const labels: Record<SyncSection, string> = { pending: 'Ir a Ventas por resolver', saleEdits: 'Ir a Ediciones de ventas', sync: 'Ir a Recepción de jornadas' };
    return { key: `worker:${worker.id}`, label: worker.name, light, summary, details, goTo: section ? { section, label: labels[section] } : undefined };
  });
}

const CAP_LABELS: Record<string, string> = {
  fiados: 'Fiados', saleEdits: 'Ediciones de ventas ya enviadas', returnAttribution: 'Devoluciones atribuidas a una venta', regret: 'Arrepentimiento',
};

export function capabilityRows(capabilities: Record<string, number> | null): Overview['capabilities'] {
  return Object.entries(CAP_LABELS).map(([key, label]) => ({
    key, label,
    state: capabilities === null ? 'unknown' as const : capabilities[key] === 1 ? 'on' as const : 'off' as const,
  }));
}

export function buildSyncOverview(input: OverviewInput): Overview {
  const channels = [driveRow(input.drive, input.now), relayRow(input.drive, input.relay, input.now)];
  const inventory = inventoryRow(input);
  const workers = workerRows(input);
  const all = [...channels, inventory, ...workers];
  const light = worstLight(all.map(row => row.light));
  const issueCount = all.filter(row => row.light === 'amber' || row.light === 'red').length;
  const headline = light === 'grey' ? 'Sin datos para evaluar la sincronización.'
    : issueCount === 0 ? 'Todo al día: la sincronización viaja bien.'
    : `${plural(issueCount, 'cosa', 'cosas')} por revisar.`;
  return {
    light, headline, issueCount, channels, inventory, publication: publicationInfo(input), workers,
    capabilities: capabilityRows(input.capabilities),
    storage: storageBar(input.relay),
  };
}
