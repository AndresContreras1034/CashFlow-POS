import { invoke } from '@tauri-apps/api/core';
import type { WorkerProfile, WorkdayExport } from '../types/workforce';
import { municipalityOf, type RouteStore } from '../utils/routes';
import { addDays, type SyncState } from '../utils/workdaySync';

export interface FieldWorker extends WorkerProfile {
  is_active: boolean;
}

interface RouteStoreRow {
  customer_id: number;
  name: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  worker_id: string | null;
}

interface WorkdayBoard {
  today: string;
  workdays: { payload: WorkdayExport; received_on: string; complete: boolean; not_saved?: string[] }[];
  absences: { worker_id: string; day: string }[];
}

export interface WorkerSalesRow {
  month: string;
  worker_id: string;
  name: string;
  sales_count: number;
  total: number;
}

/** Días hacia atrás que carga el panel. */
const HISTORY_DAYS = 60;

export const listFieldWorkers = (): Promise<FieldWorker[]> => invoke('list_field_workers');

export const saveFieldWorker = (dto: FieldWorker): Promise<FieldWorker> =>
  invoke('save_field_worker', { dto });

export interface LiveDay {
  day: string;
  sales: { at: string; store: string; total: number; items: number }[];
  visits: { at: string; store: string; outcome: string }[];
}

export interface PhoneLink {
  live?: LiveDay | null;
  worker_id: string;
  name: string | null;
  last_seen_ms: number;
  location: { latitude: number; longitude: number; accuracy_m: number; captured_at_ms: number } | null;
}

export const listPhoneLinks = (): Promise<PhoneLink[]> => invoke('list_phone_links');

export const deleteFieldWorker = (
  id: string, transferTo: string | null,
): Promise<{ deleted: boolean; moved_stores: number }> =>
  invoke('delete_field_worker', { id, transferTo });

export async function listRouteStores(): Promise<RouteStore[]> {
  const rows = await invoke<RouteStoreRow[]>('list_route_stores');
  return rows.map(row => ({
    id: String(row.customer_id),
    name: row.name,
    address: row.address ?? '',
    municipality: municipalityOf(row.address),
    coordinates: row.latitude === null || row.longitude === null ? null : [row.latitude, row.longitude],
    workerId: row.worker_id,
  }));
}

export const assignRouteStore = (storeId: string, workerId: string | null): Promise<void> =>
  invoke('assign_route_store', { customerId: Number(storeId), workerId });

/** ADM-13: reasigna varias tiendas de una vez (todas o ninguna). */
export const assignRouteStores = (
  storeIds: string[],
  workerId: string | null,
): Promise<{ moved: number; unchanged: number }> =>
  invoke('assign_route_stores', { customerIds: storeIds.map(Number), workerId });

export const setFieldAbsence = (workerId: string, day: string, absent: boolean): Promise<void> =>
  invoke('set_field_absence', { workerId, day, absent });

/** La fecha del equipo, solo para pedir el rango: "hoy" lo dice la base. */
const localDate = (): string => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });

/**
 * Las jornadas llegan resumidas: ventas sin `items` ni `payments` y tiendas
 * nuevas solo con su `key`. Lo demás se pide con `loadWorkdayDay`.
 */
export async function loadWorkdayBoard(): Promise<SyncState> {
  const to = localDate();
  const board = await invoke<WorkdayBoard>('get_workday_board', {
    from: addDays(to, -HISTORY_DAYS),
    to: addDays(to, 1),
    summary: true,
  });
  // Las que quedaron con ventas por reintentar siguen pendientes.
  const complete = board.workdays.filter(item => item.complete);
  return {
    today: board.today,
    imported: complete.map(item => item.payload),
    partial: board.workdays.filter(item => !item.complete).map(item => item.payload),
    receipts: Object.fromEntries(complete.map(item => [
      item.payload.shift.id,
      { receivedOn: item.received_on, fileName: item.payload.export_id },
    ])),
    absences: board.absences.map(item => `${item.worker_id}|${item.day}`),
  };
}

/** Las jornadas de un día, para abrir su detalle (también las que tienen ventas por resolver). */
export async function loadWorkdayDay(date: string): Promise<WorkdayExport[]> {
  const board = await invoke<WorkdayBoard>('get_workday_board', { from: date, to: date, summary: false });
  return board.workdays.map(item => item.payload);
}

export const getWorkerSales = (months: number): Promise<WorkerSalesRow[]> =>
  invoke('get_worker_sales', { months });

/**
 * Jornadas resumidas de una semana (lunes–domingo) y de la anterior, con su
 * marca de «completa», para el cierre semanal. Solo lee.
 */
export async function loadWeekBoard(weekStart: string): Promise<{
  today: string; workdays: { payload: WorkdayExport; complete: boolean; notSaved?: string[] }[]; absences: string[];
}> {
  const board = await invoke<WorkdayBoard>('get_workday_board', {
    from: addDays(weekStart, -7),
    to: addDays(weekStart, 6),
    summary: true,
  });
  return {
    today: board.today,
    workdays: board.workdays.map(item => ({ payload: item.payload, complete: item.complete, notSaved: item.not_saved })),
    absences: board.absences.map(item => `${item.worker_id}|${item.day}`),
  };
}

/** ADM-22: trabajador con ruta que no ha mandado nada al PC en las últimas N horas. */
export interface SilentWorker {
  worker_id: string;
  name: string;
  stores: number;
  last_signal_at: string | null;
  hours_silent: number | null;
}

export const listSilentWorkers = (hours = 48): Promise<SilentWorker[]> =>
  invoke('list_silent_workers', { hours });
