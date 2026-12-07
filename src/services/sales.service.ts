import { invoke } from '@tauri-apps/api/core';
import { isMobileMockEnabled } from '../utils/mobileMode';
import type {
  SaleDetail,
  CreateSaleDto,
  SaleFilterDto,
  SaleListResponse,
  VoidSaleDto,
  AssignSaleCustomerDto,
} from '../types';

export async function createSale(dto: CreateSaleDto): Promise<SaleDetail> {
  if (isMobileMockEnabled()) {
    const mock = await import('./mobileMock.service');
    return mock.createMobileMockSale(dto);
  }
  return invoke('create_sale', { dto });
}

export async function getSale(id: number): Promise<SaleDetail> {
  if (isMobileMockEnabled()) {
    const mock = await import('./mobileMock.service');
    return mock.getMobileMockSale(id);
  }
  return invoke('get_sale', { id });
}

export async function listSales(
  filter: SaleFilterDto = {}
): Promise<SaleListResponse> {
  if (isMobileMockEnabled()) {
    const mock = await import('./mobileMock.service');
    return mock.listMobileMockSales(filter);
  }
  return invoke('list_sales', { filter });
}

export async function voidSale(id: number, dto: VoidSaleDto): Promise<SaleDetail> {
  if (isMobileMockEnabled()) {
    const mock = await import('./mobileMock.service');
    return mock.voidMobileMockSale(id, dto);
  }
  return invoke('void_sale', { id, dto });
}

export async function assignSaleCustomer(
  id: number,
  dto: AssignSaleCustomerDto
): Promise<SaleDetail> {
  if (isMobileMockEnabled()) {
    const mock = await import('./mobileMock.service');
    return mock.assignMobileMockSaleCustomer(id, dto);
  }
  return invoke('assign_sale_customer', { id, dto });
}