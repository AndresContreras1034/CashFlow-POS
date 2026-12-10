import { invoke } from '@tauri-apps/api/core';
import type { CatalogEntry, WorkdayExport } from '../types/workforce';

export interface WorkdayImportReport {
  export_id: string;
  device_id: string;
  imported: { source_sale_id: string; source_invoice: string; sale_id: number }[];
  rejected: { source_sale_id: string; reason: string }[];
  replayed: boolean;
}

/** El archivo que el celular carga en "Recibir inventario". */
export interface InventorySnapshot {
  type: 'inventory_snapshot';
  schema_version: 1;
  generated_on: string;
  applied_shift_ids: string[];
  products: (CatalogEntry & { price: number })[];
  skipped_without_barcode: number;
}

export function importWorkdaySales(payload: WorkdayExport): Promise<WorkdayImportReport> {
  return invoke('import_workday_sales', { payload });
}

export function getInventorySnapshot(): Promise<InventorySnapshot> {
  return invoke('export_inventory_snapshot');
}
