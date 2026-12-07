import andresWorkdayJson from '../utils/mock-data/jornada-andres.json';
import lauraWorkdayJson from '../utils/mock-data/jornada-laura.json';
import type {
  AppSettings,
  Category,
  CreateProductDto,
  CreateSaleDto,
  InventoryValueDto,
  LowStockItemDto,
  PaginatedResponse,
  Product,
  ProductFilterDto,
  ProductStockStatsDto,
  ProductVariant,
  ProductWithCategory,
  SaleFilterDto,
  SaleListResponse,
  SaleDetail,
  AssignSaleCustomerDto,
  VoidSaleDto,
  VariantWithProduct,
} from '../types';
import type { WorkdayExport, WorkdaySale } from '../types/workforce';

const SEED_WORKDAYS = [
  andresWorkdayJson as WorkdayExport,
  lauraWorkdayJson as WorkdayExport,
];
const SEEDED_SALE_COUNT = SEED_WORKDAYS.reduce((count, workday) => count + workday.sales.length, 0);
const DEMO_CATEGORIES = ['Bebidas', 'Snacks', 'Abarrotes'];
const DEMO_SETTINGS: AppSettings = {
  id: 1,
  business_name: 'Mundo de Sabores',
  tax_id: null,
  address: 'Bogotá, Colombia',
  phone: null,
  email: null,
  currency: 'COP',
  currency_decimals: 0,
  tax_rate_bps: 0,
  tax_name: 'IVA',
  timezone: 'America/Bogota',
  ticket_header: null,
  ticket_footer: null,
  show_logo: false,
  show_tax_id: false,
  show_address: true,
  show_phone: false,
  show_cashier: true,
  show_tax_breakdown: false,
  show_discounts: true,
  show_payment_method: true,
  low_stock_default_threshold: 5,
  logo_url: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

interface MobileDemoState {
  categories: Category[];
  products: ProductWithCategory[];
  variants: VariantWithProduct[];
  sales: SaleDetail[];
  nextProductId: number;
  nextSaleId: number;
}

const timestamp = (): string => new Date().toISOString();

function copySale(sale: SaleDetail): SaleDetail {
  return {
    ...sale,
    items: sale.items.map(item => ({ ...item })),
    payments: sale.payments.map(payment => ({ ...payment })),
    item_names: sale.item_names.map(item => ({
      ...item,
      attributes: { ...item.attributes },
    })),
  };
}

function categoryForProduct(name: string): number {
  const normalized = name.toLocaleLowerCase('es');
  if (normalized.includes('agua') || normalized.includes('jugo')) return 1;
  if (normalized.includes('papas') || normalized.includes('galletas') || normalized.includes('maní')) return 2;
  return 3;
}

function createInitialState(): MobileDemoState {
  const createdAt = timestamp();
  const categories: Category[] = DEMO_CATEGORIES.map((name, index) => ({
    id: index + 1,
    name,
    is_active: true,
    created_at: createdAt,
    updated_at: createdAt,
  }));
  const seedProducts = new Map<string, { name: string; barcode: string; price: number; sold: number }>();

  for (const workday of SEED_WORKDAYS) {
    for (const sale of workday.sales) {
      for (const item of sale.items) {
        const key = item.barcode || item.name;
        const existing = seedProducts.get(key);
        if (existing) {
          existing.sold += item.quantity;
        } else {
          seedProducts.set(key, {
            name: item.name,
            barcode: item.barcode,
            price: item.unit_price,
            sold: item.quantity,
          });
        }
      }
    }
  }

  const products: ProductWithCategory[] = [];
  const variants: VariantWithProduct[] = [];
  let id = 1;
  for (const seed of seedProducts.values()) {
    const categoryId = categoryForProduct(seed.name);
    const category = categories.find(item => item.id === categoryId)!;
    const stock = id === 1 ? 0 : id === 2 ? 3 : 18 + id * 2;
    const product: ProductWithCategory = {
      id,
      category_id: category.id,
      name: seed.name,
      brand: 'Demo',
      is_active: true,
      created_at: createdAt,
      updated_at: createdAt,
      category_name: category.name,
    };
    products.push(product);
    variants.push({
      id,
      product_id: id,
      attributes: {},
      sku: `DEMO-${id.toString().padStart(3, '0')}`,
      barcode: seed.barcode,
      price: seed.price,
      cost: Math.round(seed.price * 0.65),
      stock,
      stock_min: id < 3 ? 5 : 8,
      allow_negative: false,
      is_active: true,
      created_at: createdAt,
      updated_at: createdAt,
      product_name: seed.name,
      brand: product.brand,
      category_id: category.id,
      category_name: category.name,
    });
    id += 1;
  }

  let nextSaleId = 1;
  const sales: SaleDetail[] = SEED_WORKDAYS.flatMap(workday => workday.sales.map(seedSale => {
    const saleId = nextSaleId++;
    const items = seedSale.items.map((item, index) => {
      const variant = variants.find(candidate =>
        (Boolean(item.barcode) && candidate.barcode === item.barcode)
        || candidate.product_name === item.name,
      );
      if (!variant) throw new Error(`No se encontró el producto demo ${item.name}.`);
      return {
        id: index + 1,
        sale_id: saleId,
        variant_id: variant.id,
        quantity: item.quantity,
        unit_price: item.unit_price,
        unit_cost: variant.cost,
        discount: item.discount,
        tax: item.tax,
        subtotal: item.subtotal,
      };
    });
    const payments = seedSale.payments.map((payment, index) => ({
      id: index + 1,
      sale_id: saleId,
      method: payment.method,
      amount: payment.amount,
    }));
    return {
      id: saleId,
      customer_id: null,
      subtotal: seedSale.subtotal,
      tax: seedSale.tax,
      discount: seedSale.discount,
      total: seedSale.total,
      status: seedSale.status,
      notes: null,
      courtesy_reason: null,
      cash_received: null,
      change_given: null,
      created_by: workday.worker.name,
      created_at: seedSale.created_at,
      voided_at: null,
      void_reason: null,
      voided_by: null,
      items,
      payments,
      item_names: items.map(item => {
        const variant = variants.find(candidate => candidate.id === item.variant_id)!;
        return {
          item_id: item.id,
          product_name: variant.product_name,
          sku: variant.sku ?? null,
          attributes: { ...variant.attributes },
        };
      }),
    };
  }));

  return {
    categories,
    products,
    variants,
    sales,
    nextProductId: products.length + 1,
    nextSaleId,
  };
}

let state = createInitialState();
const idempotentSales = new Map<string, SaleDetail>();

export function getMobileMockSettings(): AppSettings {
  return { ...DEMO_SETTINGS };
}

export function resetMobileMockState(): void {
  state = createInitialState();
  idempotentSales.clear();
}

export function listMobileMockCategories(): Category[] {
  return state.categories.map(category => ({ ...category }));
}

export function listMobileMockProducts(
  filter: ProductFilterDto,
): Promise<PaginatedResponse<ProductWithCategory>> {
  const query = filter.search?.trim().toLocaleLowerCase('es') ?? '';
  let products = state.products.filter(product => {
    if (query && !`${product.name} ${product.brand ?? ''} ${product.category_name}`
      .toLocaleLowerCase('es').includes(query)) return false;
    if (filter.category_id !== undefined && product.category_id !== filter.category_id) return false;
    if (filter.is_active !== undefined && product.is_active !== filter.is_active) return false;

    const variant = state.variants.find(item => item.product_id === product.id);
    if (filter.variant_is_active !== undefined && variant?.is_active !== filter.variant_is_active) return false;
    if (filter.stock_status && variant) {
      const status = variant.stock === 0 ? 'out_of_stock' : variant.stock <= variant.stock_min ? 'low' : 'ok';
      if (status !== filter.stock_status) return false;
    }
    return true;
  });

  const sortBy = filter.sort_by ?? 'name';
  const direction = filter.sort_dir === 'desc' ? -1 : 1;
  products = [...products].sort((a, b) => {
    const aValue = sortBy === 'brand'
      ? a.brand ?? ''
      : sortBy === 'category'
        ? a.category_name
        : sortBy === 'created_at'
          ? a.created_at
          : a.name;
    const bValue = sortBy === 'brand'
      ? b.brand ?? ''
      : sortBy === 'category'
        ? b.category_name
        : sortBy === 'created_at'
          ? b.created_at
          : b.name;
    return aValue.localeCompare(bValue, 'es') * direction;
  });

  const total = products.length;
  const page = Math.max(1, filter.page ?? 1);
  const pageSize = Math.max(1, filter.page_size ?? 20);
  return Promise.resolve({
    data: products.slice((page - 1) * pageSize, page * pageSize).map(product => ({ ...product })),
    total,
    page,
    page_size: pageSize,
    total_pages: Math.ceil(total / pageSize),
  });
}

export function getMobileMockLowStock(): LowStockItemDto[] {
  return state.variants
    .filter(variant => variant.stock <= variant.stock_min)
    .map(variant => ({
      variant_id: variant.id,
      product_name: variant.product_name,
      attributes: { ...variant.attributes },
      barcode: variant.barcode,
      stock: variant.stock,
      stock_min: variant.stock_min,
      stock_status: variant.stock === 0 ? 'out_of_stock' : 'low',
    }));
}

export function getMobileMockInventoryValue(): InventoryValueDto {
  const active = state.variants.filter(variant => variant.is_active);
  return {
    value_at_cost: active.reduce((sum, variant) => sum + variant.cost * Math.max(0, variant.stock), 0),
    potential_sale_value: active.reduce((sum, variant) => sum + variant.price * Math.max(0, variant.stock), 0),
    variants_without_cost: active.filter(variant => variant.cost <= 0).length,
    negative_stock_variants: active.filter(variant => variant.stock < 0).length,
    variants_valued: active.filter(variant => variant.cost > 0).length,
  };
}

export function getMobileMockProductStockStats(productIds: number[]): ProductStockStatsDto[] {
  return productIds.map(productId => {
    const variants = state.variants.filter(variant => variant.product_id === productId);
    return {
      product_id: productId,
      variant_count: variants.length,
      total_stock: variants.reduce((sum, variant) => sum + variant.stock, 0),
      min_stock_min: variants.reduce((sum, variant) => sum + variant.stock_min, 0),
    };
  });
}

export function createMobileMockProduct(dto: CreateProductDto): Product {
  const category = state.categories.find(item => item.id === dto.category_id);
  if (!category) throw new Error('Selecciona una categoría válida.');
  const createdAt = timestamp();
  const product: ProductWithCategory = {
    id: state.nextProductId++,
    category_id: dto.category_id,
    name: dto.name,
    description: dto.description,
    brand: dto.brand,
    image_url: dto.image_url,
    is_active: true,
    created_at: createdAt,
    updated_at: createdAt,
    category_name: category.name,
  };
  state.products = [...state.products, product];
  return { ...product };
}

export function updateMobileMockProduct(id: number, patch: Partial<Product>): Product {
  const product = state.products.find(item => item.id === id);
  if (!product) throw new Error(`No existe el producto ${id}.`);
  const categoryId = patch.category_id ?? product.category_id;
  const category = state.categories.find(item => item.id === categoryId);
  if (!category) throw new Error('Selecciona una categoría válida.');
  const updated: ProductWithCategory = {
    ...product,
    ...patch,
    category_id: categoryId,
    category_name: category.name,
    updated_at: timestamp(),
  };
  state.products = state.products.map(item => item.id === id ? updated : item);
  return { ...updated };
}

export function findMobileMockVariantByBarcode(barcode: string): VariantWithProduct {
  const variant = state.variants.find(item => item.barcode === barcode && item.is_active);
  if (!variant) throw new Error('No se encontró una variante activa con ese código.');
  return { ...variant, attributes: { ...variant.attributes } };
}

export function searchMobileMockVariants(query: string): VariantWithProduct[] {
  const normalized = query.trim().toLocaleLowerCase('es');
  return state.variants
    .filter(variant => variant.is_active
      && `${variant.product_name} ${variant.barcode ?? ''} ${variant.sku ?? ''}`
        .toLocaleLowerCase('es').includes(normalized))
    .map(variant => ({ ...variant, attributes: { ...variant.attributes } }));
}

export function getMobileMockVariant(id: number): ProductVariant {
  const variant = state.variants.find(item => item.id === id);
  if (!variant) throw new Error(`No existe la variante ${id}.`);
  return { ...variant, attributes: { ...variant.attributes } };
}

export function createMobileMockSale(dto: CreateSaleDto): SaleDetail {
  const idempotencyKey = dto.idempotency_key?.trim();
  if (idempotencyKey) {
    const existing = idempotentSales.get(idempotencyKey);
    if (existing) return existing;
  }

  const createdAt = timestamp();
  const items = dto.items.map((item, index) => {
    const variant = state.variants.find(entry => entry.id === item.variant_id && entry.is_active);
    if (!variant) throw new Error(`La variante ${item.variant_id} no está disponible.`);
    if (!variant.allow_negative && item.quantity > variant.stock) {
      throw new Error(`Stock insuficiente para ${variant.product_name}.`);
    }
    const discount = item.discount ?? 0;
    const subtotal = variant.price * item.quantity - discount;
    if (discount < 0 || subtotal < 0) throw new Error('El descuento no es válido.');
    return {
      id: index + 1,
      sale_id: state.nextSaleId,
      variant_id: variant.id,
      quantity: item.quantity,
      unit_price: variant.price,
      unit_cost: variant.cost,
      discount,
      tax: 0,
      subtotal,
    };
  });
  const subtotal = items.reduce((sum, item) => sum + item.unit_price * item.quantity, 0);
  const lineDiscount = items.reduce((sum, item) => sum + item.discount, 0);
  const discount = lineDiscount + (dto.discount ?? 0);
  const total = Math.max(0, subtotal - discount);
  const saleId = state.nextSaleId++;
  const payments = (dto.payments ?? []).map((payment, index) => ({
    id: index + 1,
    sale_id: saleId,
    method: payment.method,
    amount: payment.amount,
  }));
  const sale: SaleDetail = {
    id: saleId,
    customer_id: dto.customer_id ?? null,
    subtotal,
    tax: 0,
    discount,
    total,
    status: 'completed',
    notes: dto.notes ?? null,
    courtesy_reason: dto.courtesy_reason ?? null,
    cash_received: dto.cash_received ?? null,
    change_given: dto.cash_received === undefined || dto.cash_received === null
      ? null
      : Math.max(0, dto.cash_received - payments
        .filter(payment => payment.method === 'cash')
        .reduce((sum, payment) => sum + payment.amount, 0)),
    created_by: dto.created_by ?? 'mobile-demo',
    created_at: createdAt,
    voided_at: null,
    void_reason: null,
    voided_by: null,
    items,
    payments,
    item_names: items.map(item => {
      const variant = state.variants.find(entry => entry.id === item.variant_id)!;
      return {
        item_id: item.id,
        product_name: variant.product_name,
        sku: variant.sku ?? null,
        attributes: { ...variant.attributes },
      };
    }),
  };

  state.variants = state.variants.map(variant => {
    const soldQuantity = dto.items
      .filter(item => item.variant_id === variant.id)
      .reduce((sum, item) => sum + item.quantity, 0);
    return soldQuantity > 0
      ? { ...variant, stock: variant.stock - soldQuantity, updated_at: createdAt }
      : variant;
  });
  state.sales = [...state.sales, sale];
  if (idempotencyKey) idempotentSales.set(idempotencyKey, sale);
  return copySale(sale);
}

export function listMobileMockSales(filter: SaleFilterDto = {}): SaleListResponse {
  const filtered = state.sales.filter(sale => {
    if (filter.status && sale.status !== filter.status) return false;
    if (filter.created_by && sale.created_by !== filter.created_by) return false;
    if (filter.customer_id !== undefined && filter.customer_id !== null
      && sale.customer_id !== filter.customer_id) return false;
    if (filter.date_from && sale.created_at.slice(0, 10) < filter.date_from) return false;
    if (filter.date_to && sale.created_at.slice(0, 10) > filter.date_to) return false;
    if (filter.sale_id !== undefined && filter.sale_id !== null
      && sale.id !== filter.sale_id) return false;
    if (filter.payment_method
      && !sale.payments.some(payment => payment.method === filter.payment_method)) return false;
    if (filter.cash_session_id !== undefined && filter.cash_session_id !== null) return false;
    return true;
  }).sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
  const page = Math.max(1, Math.floor(filter.page ?? 1));
  const pageSize = Math.max(1, Math.floor(filter.page_size ?? 20));
  const totalAmount = filtered
    .filter(sale => sale.status === 'completed')
    .reduce((sum, sale) => sum + sale.total, 0);

  return {
    data: filtered
      .slice((page - 1) * pageSize, page * pageSize)
      .map(({ items: _items, payments: _payments, item_names: _itemNames, ...sale }) => sale),
    total: filtered.length,
    page,
    page_size: pageSize,
    total_pages: Math.ceil(filtered.length / pageSize),
    total_amount: totalAmount,
  };
}

export function getMobileMockSale(id: number): SaleDetail {
  const sale = state.sales.find(item => item.id === id);
  if (!sale) throw new Error(`No existe la venta ${id}.`);
  return copySale(sale);
}

export function voidMobileMockSale(id: number, dto: VoidSaleDto): SaleDetail {
  const sale = state.sales.find(item => item.id === id);
  if (!sale) throw new Error(`No existe la venta ${id}.`);
  if (sale.status !== 'completed') throw new Error('Solo se pueden anular ventas completadas.');
  if (!dto.reason.trim()) throw new Error('Indica el motivo de la anulación.');

  const voidedAt = timestamp();
  const quantities = new Map<number, number>();
  sale.items.forEach(item => quantities.set(
    item.variant_id,
    (quantities.get(item.variant_id) ?? 0) + item.quantity,
  ));
  state.variants = state.variants.map(variant => {
    const quantity = quantities.get(variant.id) ?? 0;
    return quantity > 0
      ? { ...variant, stock: variant.stock + quantity, updated_at: voidedAt }
      : variant;
  });

  Object.assign(sale, {
    status: dto.target_status,
    voided_at: voidedAt,
    void_reason: dto.reason.trim(),
    voided_by: dto.performed_by ?? null,
  });
  return copySale(sale);
}

export function assignMobileMockSaleCustomer(
  id: number,
  dto: AssignSaleCustomerDto,
): SaleDetail {
  const sale = state.sales.find(item => item.id === id);
  if (!sale) throw new Error(`No existe la venta ${id}.`);
  sale.customer_id = dto.customer_id;
  return copySale(sale);
}

export function getMobileDemoSalesExport(): WorkdayExport {
  const exported = JSON.parse(JSON.stringify(SEED_WORKDAYS[0])) as WorkdayExport;
  const createdSales: WorkdaySale[] = state.sales
    .filter(sale => sale.id > SEEDED_SALE_COUNT)
    .map(sale => ({
    id: `sale-demo-${sale.id}`,
    invoice: `DEMO-${String(sale.id).padStart(6, '0')}`,
    visit_id: null,
    customer_key: null,
    created_at: sale.created_at,
    status: sale.status,
    subtotal: sale.subtotal,
    discount: sale.discount,
    tax: sale.tax,
    total: sale.total,
    items: sale.items.map(item => {
      const variant = state.variants.find(entry => entry.id === item.variant_id);
      return {
        barcode: variant?.barcode ?? '',
        name: sale.item_names.find(name => name.item_id === item.id)?.product_name ?? 'Producto demo',
        quantity: item.quantity,
        unit_price: item.unit_price,
        discount: item.discount,
        tax: item.tax,
        subtotal: item.subtotal,
      };
    }),
    payments: sale.payments.map(payment => ({ method: payment.method, amount: payment.amount })),
    }));
  exported.sales = [...exported.sales, ...createdSales];
  exported.export_id = `exp-mobile-${Date.now()}`;
  exported.exported_at = timestamp();
  exported.summary = {
    visits_count: exported.visits.length,
    sales_count: exported.sales.filter(sale => sale.status === 'completed').length,
    sales_total: exported.sales
      .filter(sale => sale.status === 'completed')
      .reduce((sum, sale) => sum + sale.total, 0),
  };
  return exported;
}
