import { invoke } from '@tauri-apps/api/core';
import type { ExportEditCounts, SaleEdit, SaleEditFilter } from '../types/saleEdits';

export const listSaleEdits = (filter: SaleEditFilter): Promise<SaleEdit[]> =>
  invoke('list_sale_edits', { filter });

/** Ediciones que esperan al administrador (en revisión + huérfanas): el contador del menú. */
export const countOpenSaleEdits = (): Promise<number> => invoke('count_open_sale_edits');

export const saleEditCountsByExport = (): Promise<ExportEditCounts[]> =>
  invoke('sale_edit_counts_by_export');

/** Aplicar o rechazar (con motivo) una edición en revisión. El celular lo sabe con la próxima agenda. */
export const decideSaleEdit = (
  id: number,
  dto: { decision: 'apply' | 'reject'; note?: string; performed_by?: string },
): Promise<SaleEdit> => invoke('decide_sale_edit', { id, dto });
