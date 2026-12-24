import { invoke } from '@tauri-apps/api/core';

export interface AgendaWorker {
  id: string;
  name: string;
  driver_id: number | null;
  driver_name: string | null;
}

export interface AgendaDriver {
  id: number;
  name: string;
  linked_worker_id: string | null;
}

export interface AgendaOverview {
  workers: AgendaWorker[];
  drivers: AgendaDriver[];
}

export interface AgendaEntry {
  id: string;
  kind: 'visit' | 'task';
  store_id: number | null;
  store_name: string | null;
  text: string | null;
  active: boolean;
}

export interface AgendaDelivery {
  sale_id: number;
  /** `YYYY-MM-DD`. */
  date: string;
  store_id: number | null;
  store_name: string | null;
  sale_ref: string;
  amount_due: number;
  route_name: string;
  result_status: 'delivered' | 'not_delivered' | null;
}

export interface AgendaDay {
  /** 1 = lunes … 7 = domingo. */
  weekday: number;
  items: AgendaEntry[];
  deliveries: AgendaDelivery[];
}

export interface AssignableStore {
  customer_id: number;
  name: string;
  address: string | null;
}

export type DayRole = 'seller' | 'deliverer' | 'both';

export interface DayRoleSaved {
  weekday: number;
  role: DayRole | null;
  /** Aviso, no error: p. ej. vendedor un día con entregas programadas. */
  warning: string | null;
}

export interface AgendaView {
  worker_id: string | null;
  driver_id: number | null;
  name: string;
  role: 'seller' | 'deliverer';
  publishable: boolean;
  /** Qué hace la persona cada día (clave 1..7); sin clave = el rol de siempre. */
  day_roles?: Record<string, DayRole>;
  days: AgendaDay[];
  assignable_stores: AssignableStore[];
}

export interface AgendaItemInput {
  id: string | null;
  kind: 'visit' | 'task';
  store_id: number | null;
  text: string | null;
  active: boolean;
}

export type DeliveryReason = 'closed' | 'absent' | 'rejected' | 'no_stock' | 'other';

export interface DeliveryResult {
  sale_id: number;
  status: 'delivered' | 'not_delivered';
  reason: DeliveryReason | null;
  note: string | null;
  /** ISO 8601. */
  at: string;
  collected: number | null;
  worker_name: string;
  /** Entrega parcial (QOE-10): solo registro, no movió stock, dinero ni deuda. */
  partial?: boolean;
  partial_items?: PartialLineRecord[] | null;
}

/** Lo pedido y lo entregado de un renglón, en milésimas (1 unidad = 1000). */
export interface PartialLineRecord {
  lineId: string;
  name: string;
  ordered_milli: number;
  delivered_milli: number;
}

export const getAgendaOverview = (): Promise<AgendaOverview> => invoke('get_agenda_overview');
export const getWorkerAgenda = (workerId: string | null, driverId: number | null): Promise<AgendaView> =>
  invoke('get_worker_agenda', { workerId, driverId });
export const saveAgendaDay = (workerId: string, weekday: number, items: AgendaItemInput[]): Promise<void> =>
  invoke('save_agenda_day', { workerId, weekday, items });
export const copyAgendaDay = (
  workerId: string, fromWeekday: number, toWeekday: number, replace: boolean,
): Promise<number> => invoke('copy_agenda_day', { workerId, fromWeekday, toWeekday, replace });
export const setWorkerDayRole = (workerId: string, weekday: number, role: DayRole | null): Promise<DayRoleSaved> =>
  invoke('set_worker_day_role', { workerId, weekday, role });
export const linkAgendaDriver = (driverId: number, workerId: string | null): Promise<void> =>
  invoke('link_agenda_driver', { driverId, workerId });
export const listDeliveryResults = (weekStart: string): Promise<DeliveryResult[]> =>
  invoke('list_delivery_results', { weekStart });
