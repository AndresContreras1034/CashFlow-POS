import { invoke } from '@tauri-apps/api/core';
import type { CatalogEntry, WorkdayExport } from '../types/workforce';
import type { WorkdayCashRow } from '../utils/workdayCash';

export interface WorkdayImportReport {
  export_id: string;
  device_id: string;
  imported: { source_sale_id: string; source_invoice: string; sale_id: number }[];
  /**
   * `retryable`: falta algo en el servidor (stock, producto, cliente); se
   * arregla y se vuelve a cargar el archivo. `false`: dato inválido.
   */
  rejected: { source_sale_id: string; reason: string; retryable: boolean; attempts?: number }[];
  /** Ventas que entraron en esta pasada (`imported` repite las de pasadas anteriores). */
  new_sale_ids?: number[];
  /** Ventas anuladas en el celular: no se importan y no son un error. */
  skipped: { source_sale_id: string; reason: string }[];
  replayed: boolean;
  signed: boolean;
  device_fingerprint: string | null;
  /** `snapshot`, `current_catalog` o `unknown_snapshot`. */
  price_reference: string | null;
  price_warnings: PriceWarning[];
  /** Presentaciones vendidas con unidades distintas a las de ventas anteriores. */
  units_warnings?: UnitsWarning[];
  /** Productos de este archivo que quedaron con existencias negativas. */
  negative_stock: { barcode: string; name: string; stock: number }[];
  /** Fiados y abonos de la jornada. `warnings`: avisos que no rechazan nada (p. ej. «vencimiento inválido ignorado»). */
  credit?: { warnings?: [string, string, string][]; rejected?: [string, string, string][] };
  /** Ediciones de ventas que traía la jornada. Ausente si no trajo ninguna. */
  sale_edits?: {
    received: number; applied: number; en_revision: number; rejected: number; orphan: number;
    superseded: number; duplicates: number; folded: number; errors: [string, string][];
  };
}

export interface PendingSale {
  device_id: string;
  export_id: string;
  source_sale_id: string;
  invoice: string | null;
  worker_name: string;
  created_at: string | null;
  store_name: string | null;
  total: number | null;
  items: string[];
  reason: string;
  retryable: boolean;
}

export const listPendingSales = (): Promise<PendingSale[]> => invoke('list_pending_workday_sales');

/** Cuadre de caja por turno entre dos días (`AAAA-MM-DD`, ambos incluidos; máximo 400 días). */
export const listWorkdayCash = (from: string, to: string): Promise<WorkdayCashRow[]> =>
  invoke('list_workday_cash', { from, to });

export const retryWorkdayImport =(deviceId: string, exportId: string): Promise<WorkdayImportReport> =>
  invoke('retry_workday_import', { deviceId, exportId });

export const dismissWorkdaySale = (
  deviceId: string, exportId: string, sourceSaleId: string, reason: string,
): Promise<void> => invoke('dismiss_workday_sale', { deviceId, exportId, sourceSaleId, reason });

export interface PriceWarning {
  source_sale_id: string;
  source_invoice: string;
  barcode: string;
  /** Nombre del producto; los archivos viejos no lo traen. */
  product_name?: string | null;
  quantity: number;
  /** `null` si el producto no estaba en la lista de referencia. */
  expected_price: number | null;
  received_price: number;
}

export interface UnitsWarning {
  source_sale_id: string;
  source_invoice: string;
  barcode: string;
  quantity: number;
  current_units: number;
  previous_units: number;
}

export type DeviceStatus = 'paired' | 'unpaired' | 'key_mismatch' | 'revoked';

export interface SignatureInspection {
  signed: boolean;
  device_id: string | null;
  fingerprint: string | null;
  public_key: string | null;
  device_status: DeviceStatus | null;
  require_signature: boolean;
  accepted: boolean;
  message: string;
}

export interface WorkdayDevice {
  device_id: string;
  public_key: string;
  fingerprint: string;
  label: string | null;
  paired_by: string;
  paired_at: string;
  revoked_by: string | null;
  revoked_at: string | null;
}

export interface WorkdaySyncPolicy {
  require_signature: boolean;
  updated_by: string | null;
  updated_at: string;
}

/** Archivo de jornada firmado por el celular (ver docs/FIRMA-JORNADAS.md). */
export interface SignedWorkdayFile {
  format: 'cashflow-signed-workday';
  format_version: 1;
  algorithm: 'ed25519';
  public_key: string;
  signature: string;
  payload: string;
}

export const isSignedWorkdayFile = (value: unknown): value is SignedWorkdayFile =>
  typeof value === 'object'
  && value !== null
  && (value as { format?: unknown }).format === 'cashflow-signed-workday'
  && typeof (value as { payload?: unknown }).payload === 'string';

/** El archivo que el celular carga en "Recibir inventario". */
export interface InventorySnapshot {
  type: 'inventory_snapshot';
  schema_version: 1;
  /** El celular lo devuelve como `catalog_snapshot_id` en cada jornada. */
  snapshot_id?: string;
  /** Identidad permanente de la base; el celular la devuelve como `base_id`. */
  base_id?: string;
  generated_on: string;
  applied_shift_ids: string[];
  products: (CatalogEntry & { price: number })[];
  skipped_without_barcode: number;
  /** Orden del inventario (H-08). */
  snapshot_seq?: number;
  generated_at?: string;
  /** Tiendas asignadas; el celular toma las de su vendedor. */
  route_stores?: {
    customer_id: number; worker_id: string; name: string; address: string | null;
    latitude: number | null; longitude: number | null;
  }[];
}

/**
 * La jornada queda recibida si no le queda ningún rechazo que se pueda
 * arreglar en el servidor; los definitivos no cambian al reimportar.
 */
export const isWorkdayReceived = (report: Pick<WorkdayImportReport, 'rejected'>): boolean =>
  report.rejected.every(item => !item.retryable);

/** Acepta la jornada tal cual o el archivo firmado que la envuelve. */
export function importWorkdaySales(
  payload: WorkdayExport | SignedWorkdayFile,
): Promise<WorkdayImportReport> {
  return invoke('import_workday_sales', { payload });
}

export function inspectWorkdayFile(
  payload: WorkdayExport | SignedWorkdayFile,
): Promise<SignatureInspection> {
  return invoke('inspect_workday_file', { payload });
}

export const listWorkdayDevices = (): Promise<WorkdayDevice[]> => invoke('list_workday_devices');

export const pairWorkdayDevice = (dto: {
  device_id: string;
  public_key: string;
  label: string | null;
}): Promise<WorkdayDevice> => invoke('pair_workday_device', { dto });

export const revokeWorkdayDevice = (deviceId: string): Promise<WorkdayDevice> =>
  invoke('revoke_workday_device', { deviceId });

export const getWorkdaySyncPolicy = (): Promise<WorkdaySyncPolicy> =>
  invoke('get_workday_sync_policy');

export const setWorkdaySyncPolicy = (requireSignature: boolean): Promise<WorkdaySyncPolicy> =>
  invoke('set_workday_sync_policy', { requireSignature });

export function getInventorySnapshot(): Promise<InventorySnapshot> {
  return invoke('export_inventory_snapshot');
}

/** ADM-11 fase 2: hasta qué venta de cada celular incluye ya el inventario (sin huecos). */
export interface DeviceProgress {
  device_id: string;
  worker_id: string | null;
  /** N: ventas 1..N todas aplicadas. */
  applied_through: number;
  /** M: la venta más alta que el PC conoce de ese celular. */
  known_max: number;
  /** Ventas conocidas por encima de N que aún no están aplicadas. */
  not_applied: number;
}

export function getAppliedProgress(): Promise<DeviceProgress[]> {
  return invoke<DeviceProgress[]>('get_applied_progress');
}
