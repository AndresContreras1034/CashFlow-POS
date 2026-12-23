import { invoke } from './tauri';
import { isMobileApp } from '../utils/mobileMode';
import type {
  Category, CreateCategoryDto, UpdateCategoryDto,
  Product, ProductWithCategory, CreateProductDto, UpdateProductDto,
  ProductVariant, VariantWithProduct, CreateVariantDto, UpdateVariantDto,
  StockEntryDto, StockOutDto, StockAdjustmentDto,
  ProductFilterDto, KardexFilterDto,
  PaginatedResponse, MovementWithDetails, LowStockItemDto, InventoryValueDto,
  ProductStockStatsDto,
  ImportSummaryDto, ExportSummaryDto,
} from '../types';

// Categorías
export const listCategories = async (): Promise<Category[]> => {
  if (isMobileApp()) {
    const mobile = await import('./mobileApp.service');
    return mobile.listCategories();
  }
  return invoke('list_categories');
};

export const getCategory = (id: number): Promise<Category> =>
  invoke('get_category', { id });

export const createCategory = (dto: CreateCategoryDto): Promise<Category> =>
  invoke('create_category', { dto });

export const updateCategory = (id: number, dto: UpdateCategoryDto): Promise<Category> =>
  invoke('update_category', { id, dto });

// Productos
export const listProducts = async (
  filter: ProductFilterDto
): Promise<PaginatedResponse<ProductWithCategory>> => {
  if (isMobileApp()) {
    const mobile = await import('./mobileApp.service');
    return mobile.listProducts(filter);
  }
  return invoke('list_products', { filter });
};

export const getProduct = (id: number): Promise<ProductWithCategory> =>
  invoke('get_product', { id });

export const createProduct = async (dto: CreateProductDto): Promise<Product> => {
  return invoke('create_product', { dto });
};

export const updateProduct = async (
  id: number,
  dto: UpdateProductDto
): Promise<Product> => {
  return invoke('update_product', { id, dto });
};

export const deactivateProduct = (id: number): Promise<Product> =>
  invoke('deactivate_product', { id });

// Variantes
export const listVariants = async (productId: number): Promise<ProductVariant[]> => {
  if (isMobileApp()) {
    const mobile = await import('./mobileApp.service');
    return mobile.listVariants(productId);
  }
  return invoke('list_variants', { productId });
};

export const getVariant = async (id: number): Promise<ProductVariant> => {
  if (isMobileApp()) {
    const mobile = await import('./mobileApp.service');
    return mobile.getVariant(id);
  }
  return invoke('get_variant', { id });
};

export const generateInternalBarcode = (): Promise<string> =>
  invoke('generate_internal_barcode');

export const printVariantLabels = (variantId: number, copies: number): Promise<void> =>
  invoke('print_variant_labels', { variantId, copies });

export const findByBarcode = async (barcode: string): Promise<VariantWithProduct> => {
  if (isMobileApp()) {
    const mobile = await import('./mobileApp.service');
    return mobile.findByBarcode(barcode);
  }
  return invoke('find_by_barcode', { barcode });
};

export const searchVariants = async (
  query: string
): Promise<VariantWithProduct[]> => {
  if (isMobileApp()) {
    const mobile = await import('./mobileApp.service');
    return mobile.searchVariants(query);
  }
  return invoke('search_variants', { query });
};

export const createVariant = (
  dto: CreateVariantDto
): Promise<ProductVariant> =>
  invoke('create_variant', { dto });

export const updateVariant = (
  id: number,
  dto: UpdateVariantDto
): Promise<ProductVariant> =>
  invoke('update_variant', { id, dto });

// Movimientos de stock
export const registerStockEntry = (
  dto: StockEntryDto
): Promise<ProductVariant> =>
  invoke('register_stock_entry', { dto });

export const registerInitialStock = (
  dto: StockEntryDto
): Promise<ProductVariant> =>
  invoke('register_initial_stock', { dto });

export const registerManualEntry = (
  dto: StockEntryDto
): Promise<ProductVariant> =>
  invoke('register_manual_entry', { dto });

export const registerManualOut = (
  dto: StockOutDto
): Promise<ProductVariant> =>
  invoke('register_manual_out', { dto });

export const adjustStock = (
  dto: StockAdjustmentDto
): Promise<ProductVariant> =>
  invoke('adjust_stock', { dto });

// Kardex
export const getKardex = (
  filter: KardexFilterDto
): Promise<PaginatedResponse<MovementWithDetails>> =>
  invoke('get_kardex', { filter });

// Alertas
export const getLowStock = async (): Promise<LowStockItemDto[]> => {
  if (isMobileApp()) {
    const mobile = await import('./mobileApp.service');
    return mobile.getLowStock();
  }
  return invoke('get_low_stock');
};

export const getInventoryValue = async (): Promise<InventoryValueDto> => {
  if (isMobileApp()) {
    const mobile = await import('./mobileApp.service');
    return mobile.getInventoryValue();
  }
  return invoke('get_inventory_value');
};

export const getProductStockStats = async (
  productIds: number[],
): Promise<ProductStockStatsDto[]> => {
  if (isMobileApp()) {
    const mobile = await import('./mobileApp.service');
    return mobile.getProductStockStats(productIds);
  }
  return invoke('get_product_stock_stats', { productIds });
};

// Importación masiva de inventario
export const previewImportInventory = (
  filePath: string
): Promise<ImportSummaryDto> =>
  invoke('preview_import_inventory', { filePath });

export const executeImportInventory = (
  filePath: string,
  actor: string | null = null
): Promise<ImportSummaryDto> =>
  invoke('execute_import_inventory', { filePath, actor });

export const exportInventory = (filePath: string): Promise<ExportSummaryDto> =>
  invoke('export_inventory', { filePath });

export const exportInventoryTemplate = (filePath: string): Promise<void> =>
  invoke('export_inventory_template', { filePath });

/** Solo celular: inventario por producto (una fila por producto) y conteos de las tarjetas. */
export const listInventoryRows = async (filter: ProductFilterDto) =>
  (await import('./mobileApp.service')).listInventoryRows(filter);

export const getStockCounts = async () =>
  (await import('./mobileApp.service')).getStockCounts();
