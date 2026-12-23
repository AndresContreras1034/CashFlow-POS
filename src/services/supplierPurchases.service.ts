import { invoke } from '@tauri-apps/api/core';
import type { PaginatedResponse } from '../types';
import type {
  CatalogRow,
  CreateSupplierPurchaseDto,
  PurchaseVariantOption,
  SupplierPurchase,
  SupplierPurchaseDetail,
  SupplierPurchaseFilterDto,
  VoidSupplierPurchaseDto,
} from '../types/supplierPurchases';

export const listSupplierPurchases = (
  filter: SupplierPurchaseFilterDto = {},
): Promise<PaginatedResponse<SupplierPurchase>> => invoke('list_supplier_purchases', { filter });

export const getSupplierPurchase = (id: number): Promise<SupplierPurchaseDetail> =>
  invoke('get_supplier_purchase', { id });

export const searchPurchaseVariants = (
  query: string,
  limit = 15,
): Promise<PurchaseVariantOption[]> =>
  invoke('search_purchase_variants', { dto: { query, limit } });

/** Productos vinculados al proveedor con stock, mínimo, último costo y cajas (máx. 500). */
export const listSupplierPurchaseCatalog = (supplierId: number): Promise<CatalogRow[]> =>
  invoke('list_supplier_purchase_catalog', { supplierId });

export const createSupplierPurchase = (
  dto: CreateSupplierPurchaseDto,
): Promise<SupplierPurchaseDetail> => invoke('create_supplier_purchase', { dto });

export const voidSupplierPurchase = (
  id: number,
  dto: VoidSupplierPurchaseDto,
): Promise<SupplierPurchaseDetail> => invoke('void_supplier_purchase', { id, dto });
