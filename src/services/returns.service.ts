import { invoke } from '@tauri-apps/api/core';
import { listDeliveryDrivers, listDeliveryRoutes } from './deliveries.service';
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
 * Total devuelto por un entregador (id de `delivery_drivers`) entre dos fechas de
 * devolución, ambas incluidas, solo devoluciones confirmadas. Centésimas.
 * OJO: la nómina NO usa esto; descuenta las devoluciones de las ventas hechas por
 * cada vendedor (ver `payroll::service::devoluciones_del_periodo`).
 */
export const devolucionesDelPeriodo = (
  persona: number,
  desde: string,
  hasta: string,
): Promise<DevolucionesDelPeriodo> =>
  invoke('get_devoluciones_del_periodo', { persona, desde, hasta });

const WEEKDAYS = ['', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];

/** Rutas reales (módulo de entregas) para los selectores de devoluciones. */
export async function listRoutesForReturns(): Promise<OptionsResult> {
  const routes = await listDeliveryRoutes();
  return {
    options: routes.map(route => ({
      id: String(route.id),
      name: `${WEEKDAYS[route.weekday] ?? ''} · ${route.name}${route.is_active ? '' : ' (inactiva)'}`,
    })),
    notice: routes.length === 0 ? 'Aún no hay rutas creadas (se crean en Entregas)' : null,
  };
}

/** Entregadores reales (módulo de entregas) para los selectores de devoluciones. */
export async function listDeliverersForReturns(): Promise<OptionsResult> {
  const drivers = await listDeliveryDrivers();
  return {
    options: drivers.map(driver => ({ id: String(driver.id), name: `${driver.name}${driver.is_active ? '' : ' (inactivo)'}` })),
    notice: drivers.length === 0 ? 'Aún no hay entregadores creados (se crean en Entregas)' : null,
  };
}
