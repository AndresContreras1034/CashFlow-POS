import { invoke } from '@tauri-apps/api/core';
import type {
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
  invoke('list_rejected_seller_return_reports');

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
