/**
 * «Estado de sincronización» del celular: un resumen de una línea («Todo al día» / «N cosas por revisar») y una lista de
 * renglones con semáforo, calculados SOLO con lo que el celular ya guarda (estado de Drive/relé, cola, agenda, capacidades).
 * Funciones puras: no leen nada ni tocan la sincronización. Lo que no se sabe se dice («no disponible»), no se inventa.
 */
import { CAPABILITY_NAMES, type PcCapabilities } from './pcCapabilities';

export type Tone = 'ok' | 'info' | 'warn' | 'bad';

export const NOT_AVAILABLE = 'no disponible';

export interface SummaryInput {
  /** Hay Drive o relé conectado. */
  connected: boolean;
  inventory: {
    products: number | null | undefined;
    generatedOn: string | null;
    appliedAt: string | null;
    snapshotSeq: number | null | undefined;
  };
  /** `null` = todavía no se leyeron o el PC no las ha declarado (todo apagado). */
  capabilities: PcCapabilities | null;
  /** Ventas y otros registros por enviar, y el texto de cuándo saldrán (`sendWaitText`). */
  toSend: { sales: number; others: number; waitText: string | null };
  /** Jornadas selladas esperando subir; `failing` = ya fallaron al menos una vez. */
  queue: { total: number; failing: number };
  workdays: {
    /** Total enviadas/selladas en este celular; null si no se pudo leer. */
    total: number | null;
    /** Sin confirmar por el PC; `stale` = desde hace 3 días o más. */
    unconfirmed: number;
    stale: number;
    /** Rechazadas por el PC (cuarentena). */
    rejected: number;
    /** Reenvíos hechos tras un rechazo. */
    resends: number;
    /** Rechazadas tantas veces que ya no se reenvían. */
    blocked: number;
  };
  rejectedDeliveries: number;
  agenda: { skipped: number; trimmed: number; readError: string | null };
  errors: { last: string | null; download: string | null; advance: string | null };
  /** Avisos de vinculación/relé que ya muestra la app (texto). */
  alerts: string[];
  notOnPc: boolean;
}

export interface SummaryItem {
  key: string;
  label: string;
  value: string;
  tone: Tone;
  /** Qué hacer, si hay algo que hacer. */
  hint?: string;
}

export interface SyncSummary {
  /** `ok` si no hay nada por revisar. */
  tone: 'ok' | 'warn' | 'bad';
  headline: string;
  issueCount: number;
  items: SummaryItem[];
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const CAPABILITY_LABELS: Record<keyof PcCapabilities, string> = {
  fiados: 'fiados', saleEdits: 'editar ventas ya enviadas', returnAttribution: 'devoluciones atribuidas a una venta', regret: 'arrepentimiento', fractionalSales: 'ventas fraccionadas', relayAutoLink: 'relé automático', deliveryDetail: 'detalle de entregas', rolePerDay: 'rol por día',
};

const inventoryItem = (input: SummaryInput): SummaryItem => {
  const { products, generatedOn, appliedAt, snapshotSeq } = input.inventory;
  const label = 'Inventario del PC';
  if (products === 0) {
    return { key: 'inventory', label, value: 'Llegó vacío (0 productos)', tone: 'bad', hint: 'Pide al administrador que publique el inventario desde el PC.' };
  }
  if (products == null && !generatedOn && !appliedAt) {
    return input.connected
      ? { key: 'inventory', label, value: 'Todavía no ha llegado ninguno', tone: 'warn', hint: 'Toca «Sincronizar ahora».' }
      : { key: 'inventory', label, value: 'Sin conexión con el PC', tone: 'warn', hint: 'Vincula el celular con el código del administrador.' };
  }
  const parts = [
    products == null ? `productos: ${NOT_AVAILABLE}` : plural(products, 'producto', 'productos'),
    generatedOn ? `del ${generatedOn}` : `fecha ${NOT_AVAILABLE}`,
    snapshotSeq != null ? `versión ${snapshotSeq}` : `versión ${NOT_AVAILABLE} (PC antiguo)`,
  ];
  return { key: 'inventory', label, value: parts.join(' · '), tone: 'ok' };
};

const capabilitiesItem = (capabilities: PcCapabilities | null): SummaryItem => {
  const label = 'Funciones que admite el PC';
  if (!capabilities) return { key: 'capabilities', label, value: NOT_AVAILABLE, tone: 'info' };
  const on = CAPABILITY_NAMES.filter(name => capabilities[name]);
  const off = CAPABILITY_NAMES.filter(name => !capabilities[name]);
  if (off.length === 0) return { key: 'capabilities', label, value: 'Todas disponibles', tone: 'ok' };
  if (on.length === 0) {
    return { key: 'capabilities', label, value: 'Ninguna declarada (PC antiguo o sin agenda todavía)', tone: 'warn', hint: 'Pide al administrador actualizar el PC.' };
  }
  return {
    key: 'capabilities', label, tone: 'warn', hint: 'Pide al administrador actualizar el PC.',
    value: `Disponibles: ${on.map(name => CAPABILITY_LABELS[name]).join(', ')}. Todavía no: ${off.map(name => CAPABILITY_LABELS[name]).join(', ')}.`,
  };
};

const sendItem = (input: SummaryInput): SummaryItem => {
  const { toSend, queue } = input;
  const label = 'Por enviar';
  if (queue.failing > 0) {
    return { key: 'send', label, tone: 'warn', value: `${plural(queue.failing, 'jornada no ha podido subir', 'jornadas no han podido subir')}; se reintenta sola`, hint: 'Revisa tu conexión o toca «Enviar ya».' };
  }
  const parts: string[] = [];
  if (toSend.sales > 0) parts.push(plural(toSend.sales, 'venta', 'ventas'));
  if (toSend.others > 0) parts.push(plural(toSend.others, 'registro', 'registros'));
  const sealed = queue.total > 0 ? `${plural(queue.total, 'jornada', 'jornadas')} en cola de subida` : null;
  if (parts.length === 0 && !sealed) return { key: 'send', label, value: 'Nada pendiente', tone: 'ok' };
  // `waitText` ya dice qué hay por enviar y cuándo saldrá; sin él se arma el conteo.
  const main = toSend.waitText ?? parts.join(' · ');
  return { key: 'send', label, value: [main, sealed].filter(Boolean).join(' · '), tone: 'info' };
};

const workdaysItems = (input: SummaryInput): SummaryItem[] => {
  const { workdays } = input;
  const confirmed = workdays.total == null ? null : Math.max(0, workdays.total - workdays.unconfirmed);
  const items: SummaryItem[] = [{
    key: 'workdays', label: 'Jornadas enviadas', tone: workdays.stale > 0 ? 'warn' : 'ok',
    value: `${confirmed == null ? `confirmadas: ${NOT_AVAILABLE}` : `${confirmed} confirmada(s) por el PC`} · ${workdays.unconfirmed} sin confirmar${workdays.stale > 0 ? ` (${workdays.stale} desde hace 3 días o más)` : ''}`,
    hint: workdays.stale > 0 ? 'Envíalas otra vez o pide un inventario nuevo al administrador.' : undefined,
  }];
  if (workdays.rejected > 0) {
    items.push({
      key: 'rejected', label: 'Rechazadas por el PC', tone: 'bad',
      value: `${plural(workdays.rejected, 'jornada', 'jornadas')}${workdays.resends > 0 ? ` · ${plural(workdays.resends, 'reenvío', 'reenvíos')} hecho(s)` : ''}`,
      hint: workdays.blocked > 0 ? 'Ya no se reenvía(n) sola(s): muestra el aviso al administrador.' : 'Toca «Reenviar» en la carpeta de sincronización.',
    });
  }
  return items;
};

/** Construye el resumen. Nunca lanza. */
export function buildSyncSummary(input: SummaryInput): SyncSummary {
  const items: SummaryItem[] = [inventoryItem(input), capabilitiesItem(input.capabilities), sendItem(input), ...workdaysItems(input)];
  if (input.rejectedDeliveries > 0) {
    items.push({
      key: 'deliveries', label: 'Entregas rechazadas por el PC', tone: 'warn',
      value: plural(input.rejectedDeliveries, 'entrega que el PC no pudo guardar', 'entregas que el PC no pudo guardar'),
      hint: 'Revísalas en tu agenda; no se reenvían solas.',
    });
  }
  const { agenda } = input;
  const agendaParts: string[] = [];
  if (agenda.skipped > 0) agendaParts.push(plural(agenda.skipped, 'entrada dañada omitida', 'entradas dañadas omitidas'));
  if (agenda.trimmed > 0) agendaParts.push(plural(agenda.trimmed, 'entrada sobrante no se muestra', 'entradas sobrantes no se muestran'));
  if (agenda.readError) agendaParts.push(`no se pudo leer la agenda nueva (${agenda.readError})`);
  if (agendaParts.length > 0) {
    items.push({ key: 'agenda', label: 'Agenda del PC', value: agendaParts.join(' · '), tone: 'warn', hint: 'Avisa al administrador.' });
  }
  if (input.notOnPc) {
    items.push({ key: 'notOnPc', label: 'Vendedor en el PC', value: 'El PC no tiene un vendedor con tu ID', tone: 'bad', hint: 'Vincúlate con tu nombre en la carpeta de sincronización.' });
  }
  const errorLines = [
    input.errors.last && `Último aviso: ${input.errors.last}`,
    input.errors.download && `No se pudo bajar el inventario: ${input.errors.download}`,
    input.errors.advance && `No se pudo sincronizar con los otros vendedores: ${input.errors.advance}`,
    ...input.alerts,
  ].filter((line): line is string => !!line);
  if (errorLines.length > 0) items.push({ key: 'errors', label: 'Avisos', value: errorLines.join(' · '), tone: 'warn' });

  const bad = items.filter(item => item.tone === 'bad').length;
  const issueCount = items.filter(item => item.tone === 'bad' || item.tone === 'warn').length;
  return {
    tone: bad > 0 ? 'bad' : issueCount > 0 ? 'warn' : 'ok',
    headline: issueCount === 0 ? 'Todo al día' : `${plural(issueCount, 'cosa', 'cosas')} por revisar`,
    issueCount,
    items,
  };
}
