import { invoke } from './tauri';
import { isMobileApp } from '../utils/mobileMode';
import type {
  SaleDetail,
  CreateSaleDto,
  SaleFilterDto,
  SaleListResponse,
  VoidSaleDto,
  AssignSaleCustomerDto,
} from '../types';

export async function createSale(dto: CreateSaleDto, storeId: string | null = null): Promise<SaleDetail> {
  if (isMobileApp()) {
    const mobile = await import('./mobileApp.service');
    return mobile.createSale(dto, storeId);
  }
  return invoke('create_sale', { dto });
}

export async function getSale(id: number): Promise<SaleDetail> {
  if (isMobileApp()) {
    const mobile = await import('./mobileApp.service');
    return mobile.getSale(id);
  }
  return invoke('get_sale', { id });
}

export async function listSales(
  filter: SaleFilterDto = {}
): Promise<SaleListResponse> {
  if (isMobileApp()) {
    const mobile = await import('./mobileApp.service');
    return mobile.listSales(filter);
  }
  return invoke('list_sales', { filter });
}

export async function voidSale(id: number, dto: VoidSaleDto): Promise<SaleDetail> {
  if (isMobileApp()) {
    const mobile = await import('./mobileApp.service');
    return mobile.voidSale(id, dto);
  }
  return invoke('void_sale', { id, dto });
}

export async function assignSaleCustomer(
  id: number,
  dto: AssignSaleCustomerDto
): Promise<SaleDetail> {
  return invoke('assign_sale_customer', { id, dto });
}

/** Celular: edita una venta propia (ver `utils/saleEdit.ts`). */
export async function editSale(id: number, input: import('../utils/saleEdit').EditSaleInput): Promise<SaleDetail> {
  if (!isMobileApp()) throw new Error('Solo se pueden editar ventas en el celular.');
  const mobile = await import('./mobileApp.service');
  return mobile.editSale(id, input);
}

/** Celular: ediciones (con su decisión del PC) de esas ventas; vacío en el PC. */
export async function listSaleEdits(saleIds: number[]) {
  if (!isMobileApp() || saleIds.length === 0) return [];
  const mobile = await import('./mobileApp.service');
  return mobile.listSaleEdits(saleIds);
}

/** Celular: informes de devolución y arrepentimiento atribuidos a esas ventas (vacío en el PC). */
export async function listSaleReturns(saleIds: number[]) {
  if (!isMobileApp() || saleIds.length === 0) return [];
  const mobile = await import('./mobileApp.service');
  return mobile.listReturnsForSales(saleIds);
}
