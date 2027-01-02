import { withoutDismissed } from '../utils/dismissed';
import { invoke } from '@tauri-apps/api/core';
import type {
  CreateFiadoInput,
  CustomerPaymentPlan,
  FiadoDetail,
  FiadoFilter,
  FiadoList,
  FiadoPaymentInput,
  FiadoTotals,
  RejectedFiadoImport,
} from '../types/fiados';

export const listFiados = (filter: FiadoFilter): Promise<FiadoList> =>
  invoke('list_fiados', { filter });

/** «Me deben» y «Vencido» de todos los fiados, sumados en la base. */
export const getFiadoTotals = (today: string): Promise<FiadoTotals> =>
  invoke('get_fiado_totals', { today });

export const getFiado =(id: number, today: string): Promise<FiadoDetail> =>
  invoke('get_fiado', { id, today });

export const createFiado = (dto: CreateFiadoInput, today: string): Promise<number> =>
  invoke('create_fiado', { dto, today });

export const registerFiadoPayment = (fiadoId: number, dto: FiadoPaymentInput): Promise<number> =>
  invoke('register_fiado_payment', { fiadoId, dto });

export const previewCustomerFiadoPayment = (customerId: number, amount: number): Promise<CustomerPaymentPlan> =>
  invoke('preview_customer_fiado_payment', { customerId, amount });

export const registerCustomerFiadoPayment = (
  customerId: number,
  dto: FiadoPaymentInput,
): Promise<CustomerPaymentPlan> => invoke('register_customer_fiado_payment', { customerId, dto });

export const voidFiadoPayment = (
  paymentId: number,
  dto: { reason: string; performed_by?: string },
): Promise<number> => invoke('void_fiado_payment', { paymentId, dto });

export const writeOffFiado = (
  id: number,
  dto: { reason: string; performed_by?: string },
): Promise<void> => invoke('write_off_fiado', { id, dto });
export const voidFiado = (
  id: number,
  dto: { reason: string; performed_by?: string },
): Promise<void> => invoke('void_fiado', { id, dto });

export const listRejectedFiadoImports = (): Promise<RejectedFiadoImport[]> =>
  invoke<RejectedFiadoImport[]>('list_rejected_fiado_imports').then(rows => withoutDismissed('rejected-fiados', rows ?? []));
