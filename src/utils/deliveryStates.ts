/**
 * Lo que el PC cuenta de los resultados de entrega que NO pudo guardar (H-05): `deliveryResultStates[]` de `agenda.json`
 * (aditivo; ver `CONTRATO-VIAJE-INTEGRIDAD.md`). `rejected` = el PC no guardó esa entrega (motivo en `note`); el celular
 * lo muestra y NO la reenvía solo. `resolved` = el administrador ya lo resolvió: se quita la marca. Sin el campo (PC viejo,
 * o nada que contar) no hay marcas. El texto del PC es dato no confiable: se limita y se muestra como texto plano.
 */
import { readStored, removeStored, writeStored } from './mobileStorage';

export type DeliveryStateStatus = 'rejected' | 'resolved';

export interface DeliveryResultState {
  resultId: string;
  saleId?: string;
  status: DeliveryStateStatus;
  note?: string;
  at?: string;
}

export const MAX_DELIVERY_STATES = 200;
const NOTE_MAX = 500;
const KEY = 'cashflow.agenda.deliveryStates';

// eslint-disable-next-line no-control-regex
const clean = (value: string): string => value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

/** Lee la lista del archivo; lo dañado se omite (nunca tumba la agenda). Cuenta lo omitido. */
export function parseDeliveryResultStates(raw: unknown): { states: DeliveryResultState[]; skipped: number } {
  if (!Array.isArray(raw)) return { states: [], skipped: 0 };
  const states: DeliveryResultState[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const item of raw) {
    const record = typeof item === 'object' && item !== null && !Array.isArray(item) ? item as Record<string, unknown> : null;
    const resultId = typeof record?.resultId === 'string' ? record.resultId.trim() : '';
    const status = record?.status === 'rejected' || record?.status === 'resolved' ? record.status : null;
    if (!record || !resultId || resultId.length > 64 || !status || seen.has(resultId) || states.length >= MAX_DELIVERY_STATES) { skipped += 1; continue; }
    seen.add(resultId);
    const state: DeliveryResultState = { resultId, status };
    const sale = typeof record.saleId === 'number' && Number.isSafeInteger(record.saleId) ? String(record.saleId)
      : typeof record.saleId === 'string' ? record.saleId.trim() : '';
    if (sale && sale.length <= 64) state.saleId = sale;
    if (typeof record.note === 'string' && clean(record.note)) state.note = clean(record.note).slice(0, NOTE_MAX);
    if (typeof record.at === 'string' && Number.isFinite(Date.parse(record.at))) state.at = record.at;
    states.push(state);
  }
  return { states, skipped };
}

interface Stored { updatedAt: string; rejected: DeliveryResultState[] }

/** Las entregas que el PC rechazó, por id de resultado. */
export function loadRejectedDeliveries(): Record<string, DeliveryResultState> {
  const stored = readStored<Stored>(KEY);
  const map: Record<string, DeliveryResultState> = {};
  for (const state of Array.isArray(stored?.rejected) ? stored.rejected : []) map[state.resultId] = state;
  return map;
}

/**
 * Aplica la lista de la agenda recibida: deja marcadas solo las `rejected` (una `resolved` o ausente quita la marca).
 * Una agenda más vieja que la ya aplicada no cambia nada (el reloj del PC pudo retroceder). Devuelve las marcas nuevas.
 */
export function applyDeliveryStates(states: readonly DeliveryResultState[], agendaUpdatedAt: string): { added: DeliveryResultState[]; changed: boolean } {
  const stored = readStored<Stored>(KEY);
  if (stored && Date.parse(stored.updatedAt) > Date.parse(agendaUpdatedAt)) return { added: [], changed: false };
  const before = new Set((Array.isArray(stored?.rejected) ? stored.rejected : []).map(state => state.resultId));
  const rejected = states.filter(state => state.status === 'rejected');
  const added = rejected.filter(state => !before.has(state.resultId));
  const same = before.size === rejected.length && added.length === 0;
  if (rejected.length === 0) removeStored(KEY);
  else writeStored(KEY, { updatedAt: agendaUpdatedAt, rejected } satisfies Stored);
  return { added, changed: !same };
}

/** Texto para el entregador. */
export const rejectedDeliveryText = (state: Pick<DeliveryResultState, 'note'>): string =>
  `El PC no pudo guardar esta entrega: ${state.note ?? 'sin detalle'}. No se reenvía sola: avísale al administrador o márcala de nuevo.`;
