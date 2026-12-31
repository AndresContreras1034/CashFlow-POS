/** Datos de la app Android: todo sale de la base SQLite del celular. */
import { matchesQuery } from '../utils/storePicker';
import { getMobileBusiness, getWorkerProfile } from '../utils/workerProfile';
import Database from '@tauri-apps/plugin-sql';
import { openMobileDb, type MobileProduct } from '../db/mobileDb';
import { applyAgendaDecisions } from '../db/agendaApply';
import type {
  AppSettings, Category, CreateSaleDto, InventoryValueDto, LowStockItemDto,
  PaginatedResponse, ProductFilterDto, ProductStockStatsDto, ProductVariant,
  ProductWithCategory, SaleDetail, SaleFilterDto, SaleListResponse, VariantWithProduct,
  VoidSaleDto,
} from '../types';
import type { WorkerProfile } from '../types/workforce';
import type { RouteStore } from '../utils/routeStores';
import { readStored, removeStored, writeStored } from '../utils/mobileStorage';
import { exportName, localDay, unusedName } from '../utils/exportName';
import { saveInParts } from '../utils/saveFile';
import { encodeBackup, openBackupFile, writeParts } from '../utils/backupFile';
import { parseWorkerStoreReports, type WorkerStoreReport } from '../utils/workerStoreReports';
import type { ReturnReportRecord } from '../utils/returnReports';
import type { EditSaleInput } from '../utils/saleEdit';
import type { Agenda } from '../utils/agenda';
import { saveAgendaQuality } from '../utils/agendaStatus';
import { applyDeliveryStates } from '../utils/deliveryStates';
import { notify } from '../utils/notifications';
import { autoLinkRelay } from './relayAutoLink.service';
import { NO_EDIT_SENT_NOTICE, type PcCapabilities } from '../utils/pcCapabilities';
import { UNDO_REASON, undoBlockedText, undoVerdict, type UndoVerdict } from '../utils/undoSale';
import type { DeliveryResultRecord } from '../utils/deliveryResults';
import type { CreditPaymentInput } from '../utils/credits';
import { buildInventoryRows, classifyStock, countStates, matchesFilter, searchRows, sortRows, type InventoryRow, type StockCounts, type StockFilterValue } from '../utils/inventoryView';
import { loadQueue, loadSyncState, patchSyncState, recordAppliedBase, saveQueue } from '../utils/driveSync';
import { depart, markDeparturesSent, pendingDepartures, readVisits } from '../utils/visitLog';

const LOW_STOCK = 5;
const CATEGORY = { id: 1, name: 'General' };

let connection: ReturnType<typeof openMobileDb> | null = null;
function db() {
  connection ??= Database.load('sqlite:mobile.db')
    .then(sql => openMobileDb(sql))
    .catch(error => {
      // Permite reintentar si la base no abrió.
      connection = null;
      throw error;
    });
  return connection;
}

// Los productos se leen de SQLite una vez y se reusan hasta que algo cambie el stock.
let productsCache: Promise<MobileProduct[]> | null = null;
const products = () => {
  productsCache ??= db().then(database => database.listProducts()).catch(error => {
    productsCache = null;
    throw error;
  });
  return productsCache;
};
const invalidateProducts = () => { productsCache = null; };

/** Abre la base y lee los productos antes de que alguien entre al inventario. */
export async function warmUp(): Promise<void> {
  await products();
}

/** Una venta nueva siempre está pendiente: basta restar sus cantidades, sin volver a leer SQLite. */
function applySaleToCache(items: { variant_id: number; quantity: number; qty_milli?: number }[]): void {
  const current = productsCache;
  if (!current) return;
  const sold = new Map<number, number>(); // milésimas
  for (const item of items) sold.set(item.variant_id, (sold.get(item.variant_id) ?? 0) + (item.qty_milli ?? item.quantity * 1000));
  productsCache = current.then(list => list.map(product => {
    const milli = sold.get(product.id);
    if (!milli) return product;
    const stockMilli = product.stock_milli - milli;
    return { ...product, stock: Math.floor(stockMilli / 1000), stock_milli: stockMilli };
  }));
}

// Sin tildes y por palabras: «bombon fresa» encuentra «Bombón Bum Fresa».
const searchText = new WeakMap<MobileProduct, string>();
const textOf = (product: MobileProduct) => {
  let text = searchText.get(product);
  if (text === undefined) {
    text = `${product.name} ${product.barcode}`.toLocaleLowerCase('es');
    searchText.set(product, text);
  }
  return text;
};

const toVariant = (product: MobileProduct): VariantWithProduct => ({
  id: product.id,
  product_id: product.id,
  attributes: {},
  barcode: product.barcode,
  price: product.price,
  cost: 0,
  stock: product.stock,
  stock_milli: product.stock_milli,
  fractional: product.fractional,
  stock_min: LOW_STOCK,
  allow_negative: false,
  is_active: true,
  created_at: '',
  updated_at: '',
  product_name: product.name,
  category_id: CATEGORY.id,
  category_name: CATEGORY.name,
});

// Una sola regla para «agotado / poco / disponible»: la misma que usan las tarjetas y la lista.
const stockStatus = (stock: number) => classifyStock(stock, LOW_STOCK);

// ---------- Ajustes ----------

export async function getSettings(): Promise<AppSettings> {
  const business = getMobileBusiness();
  return {
    id: 1,
    business_name: business.name || 'Mundo de Sabores',
    tax_id: null,
    address: null,
    phone: business.phone || null,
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
    show_address: false,
    show_phone: false,
    show_cashier: true,
    show_tax_breakdown: false,
    show_discounts: true,
    show_payment_method: true,
    low_stock_default_threshold: LOW_STOCK,
    logo_url: null,
    created_at: '',
    updated_at: '',
  };
}

// ---------- Inventario ----------

export async function listCategories(): Promise<Category[]> {
  return [{ ...CATEGORY, is_active: true, created_at: '', updated_at: '' }];
}

export async function listProducts(
  filter: ProductFilterDto,
): Promise<PaginatedResponse<ProductWithCategory>> {
  const query = filter.search?.trim() ?? '';
  let found = (await products()).filter(product =>
    (!query || matchesQuery(textOf(product), query))
    && (!filter.stock_status || stockStatus(product.stock) === filter.stock_status));
  // Todos los productos recibidos están activos.
  if (filter.is_active === false || filter.variant_is_active === false) found = [];
  if (filter.sort_dir === 'desc') found.reverse();

  const page = Math.max(1, filter.page ?? 1);
  const pageSize = Math.max(1, filter.page_size ?? 20);
  return {
    data: found.slice((page - 1) * pageSize, page * pageSize).map(product => ({
      id: product.id,
      category_id: CATEGORY.id,
      name: product.name,
      is_active: true,
      created_at: '',
      updated_at: '',
      category_name: CATEGORY.name,
    })),
    total: found.length,
    page,
    page_size: pageSize,
    total_pages: Math.ceil(found.length / pageSize),
  };
}

export async function listVariants(productId: number): Promise<ProductVariant[]> {
  return (await products()).filter(product => product.id === productId).map(toVariant);
}

export async function getVariant(id: number): Promise<ProductVariant> {
  const product = (await products()).find(item => item.id === id);
  if (!product) throw new Error(`No existe el producto ${id}.`);
  return toVariant(product);
}

export async function findByBarcode(barcode: string): Promise<VariantWithProduct> {
  const product = (await products()).find(item => item.barcode === barcode);
  if (!product) throw new Error('No se encontró un producto con ese código.');
  return toVariant(product);
}

export async function searchVariants(query: string): Promise<VariantWithProduct[]> {
  return (await products())
    .filter(product => matchesQuery(textOf(product), query))
    .map(toVariant);
}

export async function getLowStock(): Promise<LowStockItemDto[]> {
  return (await products())
    .filter(product => stockStatus(product.stock) !== 'ok')
    .map(product => ({
      variant_id: product.id,
      product_name: product.name,
      attributes: {},
      barcode: product.barcode,
      stock: product.stock,
      stock_min: LOW_STOCK,
      stock_status: stockStatus(product.stock),
    }));
}

// Filas por producto (vista del vendedor). Se rehacen solo cuando cambia la lista de productos.
let rowsMemo: { source: MobileProduct[]; rows: InventoryRow[] } | null = null;
async function inventoryRows(): Promise<InventoryRow[]> {
  const source = await products();
  if (rowsMemo?.source !== source) {
    const packs = new Map((await (await db()).listPresentations()).map(pack => [pack.barcode, pack]));
    const withPacks = source.map(product => {
      const pack = packs.get(product.barcode);
      return pack ? { ...product, units: pack.units, base_barcode: pack.base_barcode } : product;
    });
    rowsMemo = { source, rows: buildInventoryRows(withPacks, LOW_STOCK) };
  }
  return rowsMemo.rows;
}

/** Inventario por producto: busca, filtra por estado, ordena y pagina. Sin variantes, costos ni códigos. */
export async function listInventoryRows(filter: ProductFilterDto): Promise<PaginatedResponse<InventoryRow>> {
  const stock = (filter.stock_status ?? '') as StockFilterValue;
  const found = sortRows(
    searchRows(await inventoryRows(), filter.search ?? '').filter(row => matchesFilter(row, stock)),
    filter.sort_dir === 'desc' ? 'desc' : 'asc',
    stock === 'low' || stock === 'out_of_stock',
  );
  const page = Math.max(1, filter.page ?? 1);
  const pageSize = Math.max(1, filter.page_size ?? 20);
  return {
    data: found.slice((page - 1) * pageSize, page * pageSize),
    total: found.length,
    page,
    page_size: pageSize,
    total_pages: Math.ceil(found.length / pageSize),
  };
}

/** Lo que dicen las tarjetas «Stock bajo» y «Agotados»: productos, con la misma regla que la lista. */
export async function getStockCounts(): Promise<StockCounts> {
  return countStates(await inventoryRows());
}

/** El vendedor no ve costos; solo el valor de venta. */
export async function getInventoryValue(): Promise<InventoryValueDto> {
  const list = await products();
  return {
    value_at_cost: 0,
    potential_sale_value: list.reduce((sum, item) => sum + item.price * Math.max(0, item.stock), 0),
    variants_without_cost: list.length,
    negative_stock_variants: list.filter(item => item.stock < 0).length,
    variants_valued: 0,
  };
}

export async function getProductStockStats(productIds: number[]): Promise<ProductStockStatsDto[]> {
  const byId = new Map((await products()).map(item => [item.id, item]));
  return productIds.map(id => {
    const product = byId.get(id);
    return {
      product_id: id,
      variant_count: product ? 1 : 0,
      total_stock: product?.stock ?? 0,
      min_stock_min: LOW_STOCK,
    };
  });
}

// ---------- Ventas ----------

/** Algo cambió hoy (venta, anulación o visita): se le cuenta al PC enseguida. */
export const ACTIVITY_EVENT = 'cashflow-activity';
const activity = () => { globalThis.dispatchEvent?.(new Event(ACTIVITY_EVENT)); };

export async function createSale(dto: CreateSaleDto, storeId: string | null): Promise<SaleDetail> {
  const sale = await (await db()).createSale(dto, storeId);
  if (sale.status === 'completed') applySaleToCache(sale.items);
  else invalidateProducts();
  activity();
  return sale;
}

export async function getSale(id: number): Promise<SaleDetail> {
  return (await db()).getSale(id);
}

/** ¿Se puede deshacer esta venta ahora? (≤ 5 min, sin enviar, sin devoluciones ni abonos). */
export async function undoSaleVerdict(id: number, now: number = Date.now()): Promise<UndoVerdict> {
  const database = await db();
  const sale = await database.getSale(id);
  const returns = (await database.listReturnsForSales([id])).filter(report => report.validationStatus !== 'rejected');
  const abonos = sale.credit?.id ? await database.listCreditPayments(sale.credit.id) : [];
  return undoVerdict({
    status: sale.status, createdAt: sale.created_at, voidReason: sale.void_reason,
    sent: await database.wasSaleSent(id), hasFollowUps: returns.length > 0 || abonos.length > 0,
  }, now);
}

/**
 * Deshace una venta reciente reutilizando la anulación (`voidSale`): el stock vuelve al instante.
 * Idempotente: un segundo toque (o dos a la vez) devuelve la venta ya deshecha, sin anular otra cosa.
 */
export async function undoSale(id: number, now: number = Date.now()): Promise<SaleDetail> {
  const verdict = await undoSaleVerdict(id, now);
  if (verdict.kind === 'done') return (await db()).getSale(id);
  const blocked = undoBlockedText(verdict);
  if (blocked) throw new Error(blocked);
  try {
    const sale = await (await db()).voidSale(id, { target_status: 'cancelled', reason: UNDO_REASON, performed_by: getWorkerProfile().name });
    refreshProducts();
    activity();
    return sale;
  } catch (error) {
    // Otro toque llegó primero (la anulación se serializa): si quedó deshecha, es el mismo resultado.
    const current = await (await db()).getSale(id);
    if (current.status === 'cancelled' && current.void_reason === UNDO_REASON) return current;
    throw error;
  }
}

export async function voidSale(id: number, dto: VoidSaleDto): Promise<SaleDetail> {
  const sale = await (await db()).voidSale(id, dto);
  invalidateProducts();
  activity();
  return sale;
}

export async function listSales(filter: SaleFilterDto = {}): Promise<SaleListResponse> {
  const page = Math.max(1, filter.page ?? 1);
  const pageSize = Math.max(1, filter.page_size ?? 20);
  const result = await (await db()).listSalesPage({
    status: filter.status,
    createdBy: filter.created_by,
    dateFrom: filter.date_from,
    dateTo: filter.date_to,
    saleId: filter.sale_id,
    paymentMethod: filter.payment_method,
    withReturn: filter.with_return ?? undefined,
    storeIds: filter.store_ids,
    page,
    pageSize,
  });
  return {
    data: result.sales.map(({ items: _items, payments: _payments, item_names: _names, ...sale }) => sale),
    total: result.total,
    page,
    page_size: pageSize,
    total_pages: Math.ceil(result.total / pageSize),
    total_amount: result.totalAmount,
  };
}

/** Ventas completadas de un rango de días de Colombia, con sus renglones (para el resumen de Informes). */
export async function listSalesInRange(from: string, to: string) {
  const page = await (await db()).listSalesPage({ status: 'completed', dateFrom: from, dateTo: to, page: 1, pageSize: 100_000 });
  return page.sales;
}

// ---------- Tiendas y visitas ----------

// Las versiones anteriores guardaban esto fuera de la base. Se pasa una sola vez.
const LEGACY_STORES = 'cashflow-mobile-stores:v1';
const legacyReports = (workerId: string) => `cashflow-worker-store-reports:${workerId}`;

export async function listStores(workerId: string): Promise<RouteStore[]> {
  const database = await db();
  const legacy = readStored<{ stores?: RouteStore[] }>(LEGACY_STORES);
  if (legacy) {
    for (const store of legacy.stores ?? []) await database.saveStore(store, workerId);
    removeStored(LEGACY_STORES);
  }
  return database.listStores();
}

export async function saveStore(store: RouteStore, workerId: string): Promise<void> {
  await (await db()).saveStore(store, workerId);
}

/** Con `since`, lo reciente y lo que falta por enviar; sin él, todo. */
export async function listReports(workerId: string, since?: string): Promise<WorkerStoreReport[]> {
  const database = await db();
  const legacy = readStored<unknown>(legacyReports(workerId));
  if (legacy) {
    await database.saveReports(parseWorkerStoreReports(JSON.stringify(legacy)));
    removeStored(legacyReports(workerId));
  }
  return database.listReports(workerId, since);
}

export async function countReports(workerId: string): Promise<number> {
  return (await db()).countReports(workerId);
}

export async function saveReports(reports: WorkerStoreReport[]): Promise<void> {
  await (await db()).saveReports(reports);
  activity();
}

// ---------- Informes de devolución y semana ----------

export const listReturnReports = async (workerId: string) => (await db()).listReturnReports(workerId);

export async function saveReturnReport(report: ReturnReportRecord): Promise<void> {
  await (await db()).saveReturnReport(report);
  activity();
}

export const listSalesForReturn = async (storeId: string) => (await db()).listSalesForReturn(storeId);
export const listReturnsForSales = async (saleIds: number[]) => (await db()).listReturnsForSales(saleIds);

// ---------- Edición de ventas ----------

export async function editSale(id: number, input: EditSaleInput): Promise<SaleDetail> {
  const sale = await (await db()).editSale(id, input, getWorkerProfile().id);
  refreshProducts();
  activity();
  return sale;
}

export const listSaleEdits = async (saleIds: number[]) => (await db()).listSaleEdits(saleIds);

export async function deleteReturnReport(id: string): Promise<void> {
  await (await db()).deleteReturnReport(id);
}

/** Busca en el catálogo local (nombre o código) para armar un informe de devolución. */
export async function searchCatalog(query: string, limit = 20): Promise<{ barcode: string; name: string }[]> {
  return (await products())
    .filter(product => !query.trim() || matchesQuery(textOf(product), query))
    .slice(0, limit)
    .map(product => ({ barcode: product.barcode, name: product.name }));
}

// ---------- Agenda del trabajador y entregas ----------

/** Llegó una agenda nueva del PC: las pantallas la vuelven a leer. */
export const AGENDA_CHANGED = 'cashflow:agenda';

/** Cambiaron las capacidades que declara el PC: las pantallas las vuelven a leer. */
export const CAPABILITIES_CHANGED = 'cashflow:capabilities';

/** Lo que el PC declaró entender; sin noticias = todo apagado. */
export async function getCapabilities(): Promise<PcCapabilities> {
  return (await (await db()).getCapabilities()).capabilities;
}

/** Decimales de la moneda con que el PC redondea una línea fraccionaria (los del último inventario; 0 = COP). */
export async function getPcDecimals(): Promise<number> {
  return (await db()).pcDecimals();
}

/** Por qué una venta ya enviada no se puede editar todavía (el PC no declara `saleEdits`), o null. */
export async function sentEditBlock(saleId: number): Promise<string | null> {
  const database = await db();
  if ((await database.getCapabilities()).capabilities.saleEdits) return null;
  return (await database.wasSaleSent(saleId)) ? NO_EDIT_SENT_NOTICE : null;
}

export const getAgenda = async (workerId: string) => (await db()).getAgenda(workerId);

/** Guarda la agenda ya validada. Devuelve true si es nueva (una más vieja o igual no cambia nada). */
export async function saveAgenda(agenda: Agenda, today: string, quality?: { skipped: number; trimmed: number }): Promise<boolean> {
  const database = await db();
  const applied = await applyAgendaDecisions(database, agenda);
  // H-21: lo que no se pudo leer o no cupo se le dice al vendedor (antes se perdía en silencio).
  if (quality) saveAgendaQuality(quality);
  // H-05: entregas que el PC no pudo guardar (marca) o ya resolvió (se quita la marca). Sin el campo: sin marcas.
  const marks = applyDeliveryStates(applied.deliveryResultStates, agenda.updatedAt);
  if (marks.added.length > 0) {
    notify(marks.added.length === 1 ? 'El PC no pudo guardar una entrega. Revísala en tu agenda.' : `El PC no pudo guardar ${marks.added.length} entregas. Revísalas en tu agenda.`, 'warn');
  }
  if (marks.changed) globalThis.dispatchEvent?.(new Event(AGENDA_CHANGED));
  if (applied.capabilitiesChanged) globalThis.dispatchEvent?.(new Event(CAPABILITIES_CHANGED));
  if (applied.returnsChanged > 0) globalThis.dispatchEvent?.(new Event(ACTIVITY_EVENT));
  if (applied.editsChanged > 0) {
    // Un rechazo o una aplicación cambia lo que muestra el historial y las existencias.
    refreshProducts();
    globalThis.dispatchEvent?.(new Event(ACTIVITY_EVENT));
  }
  const changed = await database.saveAgenda(applied.plain, today);
  if (changed) globalThis.dispatchEvent?.(new Event(AGENDA_CHANGED));
  // Relé automático: sin esperar (el canje puede tardar y no debe frenar la configuración); no lanza nunca.
  if (applied.relay) void autoLinkRelay(applied.relay, applied.capabilities);
  return changed;
}

export const listTaskDone = async (from: string, to: string) => (await db()).listTaskDone(from, to);

export async function setTaskDone(entryId: string, day: string, done: boolean): Promise<void> {
  await (await db()).setTaskDone(entryId, day, done);
  globalThis.dispatchEvent?.(new Event(AGENDA_CHANGED));
}

export const listDeliveryResults = async (workerId: string, sinceDay?: string) =>
  (await db()).listDeliveryResults(workerId, sinceDay);

export async function saveDeliveryResult(result: DeliveryResultRecord): Promise<void> {
  await (await db()).saveDeliveryResult(result);
  activity();
  globalThis.dispatchEvent?.(new Event(AGENDA_CHANGED));
}

export const salesByDayStore = async (from: string, to: string) => (await db()).salesByDayStore(from, to);

/** El vendedor marca que salió: se envía como una venta, apenas ocurre. */
export function leaveStore(storeId: string, result: Parameters<typeof depart>[1]): void {
  depart(storeId, result);
  activity();
}

// ---------- Jornada ----------

export async function getPendingSummary(reports: WorkerStoreReport[]) {
  const database = await db();
  const pending = await database.pendingWork(reports);
  return {
    sales: pending.sales.length,
    total: pending.sales
      .filter(sale => sale.status === 'completed')
      .reduce((sum, sale) => sum + sale.total, 0),
    reports: pending.reports.length,
    returnReports: (await database.pendingReturnReports()).length,
    deliveryResults: (await database.pendingDeliveryResults()).length,
    // Un abono o la corrección de una venta ya enviada también se envían solos, sin esperar otra venta.
    payments: (await database.exportablePayments(pending.sales)).length,
    edits: (await database.getCapabilities()).capabilities.saleEdits ? (await database.pendingSaleEdits()).length : 0,
    lastExport: await database.lastExport(),
    unconfirmed: await database.unconfirmedExports(),
  };
}

/** De estas ventas, las que ya se sellaron en una jornada (`sent_sales`). Una consulta por venta: el historial pagina de 20. */
export async function sentSaleIds(ids: readonly number[]): Promise<Set<number>> {
  const database = await db();
  const flags = await Promise.all(ids.map(async id => [id, await database.wasSaleSent(id)] as const));
  return new Set(flags.filter(([, sent]) => sent).map(([id]) => id));
}

export async function listWorkdayExports(query: { from?: string; page: number; pageSize: number }) {
  return (await db()).listExports(query);
}

/** Jornadas cerradas que ningún inventario del PC ha confirmado. */
export async function unconfirmedWorkdays() {
  return (await db()).unconfirmedExports();
}

export async function getWorkdayExport(exportId: string) {
  return (await db()).getExport(exportId);
}

/** Guarda quién usa el celular, si no deja ventas de otro vendedor sin confirmar. */
export async function claimWorkerId(workerId: string): Promise<void> {
  const database = await db();
  const other = await database.workerIdConflict(workerId);
  if (other) {
    throw new Error(`Este celular tiene ventas sin confirmar del ID "${other}". Usa ese ID o avisa al administrador.`);
  }
  await database.rememberWorkerId(workerId);
}

/** ID de otro trabajador con ventas sin confirmar en este celular (impide cambiar de trabajador sin mezclar colas); null si se puede. */
export async function workerSwitchBlocker(): Promise<string | null> {
  return (await db()).workerIdConflict('\u0000otro-trabajador');
}

/** Ventas guardadas en el celular que el PC aún no confirmó (por enviar o enviadas sin confirmar). */
export async function countUnsent(): Promise<number> {
  const summary = await getPendingSummary([]);
  return summary.sales + summary.unconfirmed.length;
}

export async function closeWorkday(
  worker: WorkerProfile,
  reports: WorkerStoreReport[],
  stores: RouteStore[],
) {
  const visits = readVisits();
  const workdays = await (await db()).closeWorkday(worker, reports, stores, new Date(), visits);
  markDeparturesSent(pendingDepartures(visits));
  invalidateProducts();
  return workdays;
}

/** Cambiaron las existencias por fuera de este celular: hay que volver a leer. */
export const PRODUCTS_CHANGED = 'cashflow:products';
export function refreshProducts(): void {
  invalidateProducts();
  globalThis.dispatchEvent?.(new Event(PRODUCTS_CHANGED));
}

export async function advanceSales() {
  return (await db()).advanceSales();
}

/** Se emite cuando llega una ruta nueva, para volver a leer las tiendas. */
export const STORES_CHANGED = 'cashflow:stores';

/** Saca de la cola y de los avisos lo que es de una base anterior del PC (queda en el historial). */
export async function dropSetAsideFromQueue(exportIds?: readonly string[]): Promise<void> {
  const gone = new Set(exportIds ?? await (await db()).setAsideExportIds());
  if (gone.size === 0) return;
  const queue = loadQueue();
  if (queue.some(item => gone.has(item.exportId))) saveQueue(queue.filter(item => !gone.has(item.exportId)));
  const { rejections } = loadSyncState();
  if (rejections.some(item => gone.has(item.exportId))) {
    patchSyncState({ rejections: rejections.filter(item => !gone.has(item.exportId)) });
  }
}

/** Un rechazo que llegó por el relé se olvida cuando el inventario del PC ya incluye esa jornada. */
async function forgetConfirmedRejections(): Promise<void> {
  const { rejections } = loadSyncState();
  if (!rejections.some(item => item.source === 'relay')) return;
  const open = new Set((await unconfirmedWorkdays()).map(workday => workday.export_id));
  patchSyncState({ rejections: rejections.filter(item => item.source !== 'relay' || open.has(item.exportId)) });
}

export async function applyInventory(raw: unknown) {
  const result = await (await db()).applyInventory(raw, getWorkerProfile().id);
  recordAppliedBase(raw);
  if (result.baseSwitch) {
    await dropSetAsideFromQueue(result.baseSwitch.exportIds);
    // Las salidas de tienda ya anotadas eran de la base anterior: no vuelven a enviarse.
    markDeparturesSent(pendingDepartures());
    const { unsentSales } = result.baseSwitch;
    notify(unsentSales > 0
      ? `El PC cambió de base de datos. ${unsentSales} venta(s) sin enviar de la base anterior quedaron guardadas en este celular y ya no se enviarán. Revísalas en el Historial y avisa al administrador.`
      : 'El PC cambió de base de datos. No había ventas sin enviar; el historial anterior sigue guardado en este celular.', 'warn');
  }
  if (result.duplicated.length > 0) {
    const shown = result.duplicated.slice(0, 3).join('; ');
    const more = result.duplicated.length > 3 ? ` y ${result.duplicated.length - 3} más` : '';
    notify(`El inventario trae códigos de barras repetidos (solo quedó el primero de cada uno). Pide al administrador que los corrija en el PC: ${shown}${more}.`, 'warn');
  }
  await forgetConfirmedRejections();
  refreshProducts();
  globalThis.dispatchEvent?.(new Event(STORES_CHANGED));
  return result;
}

// ---------- Respaldo del celular ----------

const LAST_BACKUP_KEY = 'cashflow.mobile.lastBackupAt';

/** Fecha (ISO) del último respaldo guardado desde este celular. */
export const lastMobileBackupAt = (): string | null => readStored<string>(LAST_BACKUP_KEY);

/** Guarda un archivo comprimido con todo lo del celular. false si la persona canceló. */
export async function exportMobileBackup(): Promise<boolean> {
  const database = await db();
  const now = new Date();
  // El destino se pide antes: así nunca se arma el respaldo entero en memoria.
  const saved = await saveInParts(unusedName(exportName('Respaldo', localDay(now), now, getWorkerProfile().name, 'json.gz')), write =>
    database.streamBackup(
      (header, rows) => writeParts(encodeBackup(header, rows), write),
      now,
      getWorkerProfile().id,
    ));
  if (saved) writeStored(LAST_BACKUP_KEY, now.toISOString());
  return saved;
}

/** Solo en un celular sin ventas (nuevo o reinstalado). Acepta también los .json antiguos. */
export async function restoreMobileBackup(file: Blob): Promise<{ sales: number; generatedAt: string }> {
  const database = await db();
  const source = await openBackupFile(file);
  const workerId = getWorkerProfile().id;
  const result = 'legacy' in source
    ? await database.restoreBackup(source.legacy, workerId)
    : await database.restoreFrom(source, workerId);
  invalidateProducts();
  return result;
}

/** Una restauración anterior se cortó: hay que volver a restaurar el respaldo. */
export async function isMobileRestoreIncomplete(): Promise<boolean> {
  return (await db()).isRestoreIncomplete();
}

/** `snapshot_id` del último inventario aplicado en este celular. */
export async function currentSnapshotId(): Promise<string | undefined> {
  return (await db()).latestSnapshotId();
}

// ---------- Fiados y abonos ----------

/** Cambiaron los fiados o sus abonos: la pantalla «Fiados» los vuelve a leer. */
export const CREDITS_CHANGED = 'cashflow:credits';

export const listCredits = async () => (await db()).listCredits();

/** Registra un abono a un fiado (tope = saldo; exige que el PC declare `fiados`). */
export async function registerCreditPayment(input: CreditPaymentInput) {
  const payment = await (await db()).registerCreditPayment(input, getWorkerProfile().id);
  globalThis.dispatchEvent?.(new Event(CREDITS_CHANGED));
  activity();
  return payment;
}
