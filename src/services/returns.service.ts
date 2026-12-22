import { invoke } from '@tauri-apps/api/core';
import type {
  CreateReturnInput,
  DevolucionesDelPeriodo,
  OptionsResult,
  ReturnDetail,
  ReturnFilter,
  ReturnItemInput,
  ReturnListResponse,
  ReturnPreview,
  ReturnableSale,
} from '../types/returns';

// Flaco a propósito: toda la lógica de dinero vive en el backend (Rust).

export const createSaleReturn = (dto: CreateReturnInput): Promise<ReturnDetail> =>
  invoke('create_sale_return', { dto });

export const previewSaleReturn = (
  saleId: number,
  items: ReturnItemInput[],
): Promise<ReturnPreview> => invoke('preview_sale_return', { saleId, items });

export const voidSaleReturn = (
  id: number,
  dto: { reason: string; performed_by?: string },
): Promise<ReturnDetail> => invoke('void_sale_return', { id, dto });

export const getSaleReturn = (id: number): Promise<ReturnDetail> =>
  invoke('get_sale_return', { id });

export const getReturnableSale = (saleId: number): Promise<ReturnableSale> =>
  invoke('get_returnable_sale', { saleId });

export const listSaleReturns = (filter: ReturnFilter = {}): Promise<ReturnListResponse> =>
  invoke('list_sale_returns', { filter });

/**
 * Total devuelto por una persona (entregador) entre dos fechas de devolución,
 * ambas incluidas, solo devoluciones confirmadas. Centésimas con IVA incluido.
 * Pensado para que la nómina descuente devoluciones de la comisión.
 */
export const devolucionesDelPeriodo = (
  persona: string,
  desde: string,
  hasta: string,
): Promise<DevolucionesDelPeriodo> =>
  invoke('get_devoluciones_del_periodo', { persona, desde, hasta });

// ─────────────────────────────────────────────────────────────────────────
// INTEGRACIÓN PENDIENTE (migración 061: rutas y entregadores).
// Estas dos funciones son el ÚNICO punto que conoce de dónde salen las rutas
// y los entregadores. Hoy NO existe la tabla de rutas en esta rama: devuelven
// una lista vacía con un aviso honesto (no se inventan datos). Al fusionar
// 061, sustituir el cuerpo por el servicio real de rutas/entregadores y
// devolver `{ options: [{ id, name }], notice: null }`.
// ─────────────────────────────────────────────────────────────────────────
export async function listRoutesForReturns(): Promise<OptionsResult> {
  return { options: [], notice: 'Aún no hay rutas creadas' };
}

export async function listDeliverersForReturns(): Promise<OptionsResult> {
  return { options: [], notice: 'Aún no hay entregadores creados' };
}
