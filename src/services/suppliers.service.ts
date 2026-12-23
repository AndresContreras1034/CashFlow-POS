import { invoke } from '@tauri-apps/api/core';
import type { PaginatedResponse } from '../types';
import type {
  BulkLinkDto,
  BulkLinkResult,
  CreateSupplierDto,
  LinkableFilterDto,
  LinkableIds,
  LinkablePage,
  LinkSupplierVariantDto,
  RegisteredOrder,
  RegisterShortageOrderDto,
  RestockFilterDto,
  RestockGroup,
  RestockOverview,
  ShortageOverview,
  SetSupplierCategoriesDto,
  SetSupplierActiveDto,
  Supplier,
  SupplierCategory,
  SupplierFilterDto,
  SupplierImportDto,
  SupplierImportPreview,
  SupplierImportResult,
  SupplierOverview,
  SupplierPayables,
  SupplierVariantFilterDto,
  SupplierVariantLink,
  SupplierVariantView,
  UnlinkSupplierVariantDto,
  UpdateSupplierDto,
  UpdateSupplierVariantDto,
  VariantSupplier,
} from '../types/suppliers';

export const listSuppliers = (
  filter: SupplierFilterDto = {},
): Promise<PaginatedResponse<SupplierOverview>> => invoke('list_suppliers', { filter });

export const getSupplier = (id: number): Promise<SupplierOverview> =>
  invoke('get_supplier', { id });

export const createSupplier = (dto: CreateSupplierDto): Promise<Supplier> =>
  invoke('create_supplier', { dto });

export const updateSupplier = (id: number, dto: UpdateSupplierDto): Promise<Supplier> =>
  invoke('update_supplier', { id, dto });

export const setSupplierActive = (
  id: number,
  dto: SetSupplierActiveDto,
): Promise<Supplier> => invoke('set_supplier_active', { id, dto });

export const setSupplierCategories = (
  supplierId: number,
  categoryIds: number[],
  updatedBy?: string | null,
): Promise<void> => {
  const dto: SetSupplierCategoriesDto = { category_ids: categoryIds, updated_by: updatedBy };
  return invoke('set_supplier_categories', { supplierId, dto });
};

export const listSupplierCategories = (supplierId: number): Promise<SupplierCategory[]> =>
  invoke('list_supplier_categories', { supplierId });

export const linkSupplierVariant = (
  supplierId: number,
  dto: LinkSupplierVariantDto,
): Promise<SupplierVariantLink> => invoke('link_supplier_variant', { supplierId, dto });

export const updateSupplierVariant = (
  linkId: number,
  dto: UpdateSupplierVariantDto,
): Promise<SupplierVariantLink> => invoke('update_supplier_variant', { linkId, dto });

export const unlinkSupplierVariant = (
  linkId: number,
  dto: UnlinkSupplierVariantDto,
): Promise<void> => invoke('unlink_supplier_variant', { linkId, dto });

export const listSupplierVariants = (
  supplierId: number,
  filter: SupplierVariantFilterDto = {},
): Promise<PaginatedResponse<SupplierVariantView>> =>
  invoke('list_supplier_variants', { supplierId, filter });

export const linkSupplierVariants = (
  supplierId: number,
  dto: BulkLinkDto,
): Promise<BulkLinkResult> => invoke('link_supplier_variants', { supplierId, dto });

export const searchLinkableVariants = (
  supplierId: number,
  filter: LinkableFilterDto = {},
): Promise<LinkablePage> => invoke('search_linkable_variants', { supplierId, filter });

export const listLinkableVariantIds = (
  supplierId: number,
  filter: LinkableFilterDto = {},
): Promise<LinkableIds> => invoke('list_linkable_variant_ids', { supplierId, filter });

export const listVariantSuppliers = (variantId: number): Promise<VariantSupplier[]> =>
  invoke('list_variant_suppliers', { variantId });

export const getRestockOverview = (
  filter: RestockFilterDto = {},
): Promise<RestockOverview> => invoke('get_restock_overview', { filter });

export const getSupplierRestock = (
  supplierId: number,
  windowDays?: number | null,
  coverDays?: number | null,
): Promise<RestockGroup> =>
  invoke('get_supplier_restock', { supplierId, windowDays, coverDays });

export const getSupplierPayables = (supplierId: number): Promise<SupplierPayables> =>
  invoke('get_supplier_payables', { supplierId });

export const getShortages = (
  windowDays?: number | null,
  coverDays?: number | null,
): Promise<ShortageOverview> => invoke('get_shortages', { windowDays, coverDays });

/** «Registrar pedido (no suma stock)»: crea el pedido sin tocar el stock (sube al recibirlo). */
export const registerShortageOrder = (
  dto: RegisterShortageOrderDto,
): Promise<RegisteredOrder> => invoke('register_shortage_order', { dto });

/** Vista previa de la importación (no escribe nada). */
export const previewSupplierImport = (dto: SupplierImportDto): Promise<SupplierImportPreview> =>
  invoke('preview_supplier_import', { dto });

/** Aplica la importación: todo o nada, repetirla no duplica. */
export const applySupplierImport = (dto: SupplierImportDto): Promise<SupplierImportResult> =>
  invoke('apply_supplier_import', { dto });
