import { withoutDismissed } from '../utils/dismissed';
import { invoke } from '@tauri-apps/api/core';
import type { ReturnDetail } from '../types/returns';
import type {
  CandidateSale,
  RejectedSellerReport,
  ResolveSellerReportInput,
  ReturnsSummary,
  ValidateSellerReportInput,
  SellerReport,
  SellerReportFilter,
  SellerReportList,
} from '../types/sellerReports';

export const listSellerReturnReports = (filter: SellerReportFilter): Promise<SellerReportList> =>
  invoke('list_seller_return_reports', { filter });

export const countPendingSellerReturnReports = (): Promise<number> =>
  invoke('count_pending_seller_return_reports');

export const listRejectedSellerReturnReports = (): Promise<RejectedSellerReport[]> =>
  invoke<RejectedSellerReport[]>('list_rejected_seller_return_reports').then(rows => withoutDismissed('rejected-returns', rows ?? []));

export const resolveSellerReturnReport = (
  id: number,
  dto: ResolveSellerReportInput,
): Promise<SellerReport> => invoke('resolve_seller_return_report', { id, dto });

/** Aceptar, ajustar o rechazar una devolución declarada: solo al validar vuelve el stock. */
export const validateSellerReturnReport = (
  id: number,
  dto: ValidateSellerReportInput,
): Promise<SellerReport> => invoke('validate_seller_return_report', { id, dto });

export const sellerReturnsSummary = (filter: {
  date_from?: string;
  date_to?: string;
}): Promise<ReturnsSummary> => invoke('seller_returns_summary', { filter });

/** Vincular a mano un informe por validar con una venta del PC. */
export const linkSellerReturnReport = (
  id: number,
  saleId: number,
  performedBy?: string,
): Promise<SellerReport> =>
  invoke('link_seller_return_report', { id, saleId, performedBy });

/** Dejar un informe «sin venta». */
export const unlinkSellerReturnReport = (id: number, performedBy?: string): Promise<SellerReport> =>
  invoke('unlink_seller_return_report', { id, performedBy });

/** Ventas del vendedor (mismo celular) candidatas a vincular, con texto opcional. */
export const searchSalesForReturnReport = (id: number, text?: string): Promise<CandidateSale[]> =>
  invoke('search_sales_for_return_report', { id, text: text?.trim() || null });

/** Informes atribuidos a una venta (para su detalle). */
export const listSellerReturnReportsForSale = (saleId: number): Promise<SellerReport[]> =>
  invoke('list_seller_return_reports_for_sale', { saleId });

/** Registrar la devolución de DINERO de un informe validado: no vuelve a subir stock. */
export const returnMoneyForSellerReport = (
  id: number,
  dto?: { destination?: 'restock' | 'waste'; performed_by?: string },
): Promise<ReturnDetail> => invoke('return_money_for_seller_report', { id, dto: dto ?? null });
