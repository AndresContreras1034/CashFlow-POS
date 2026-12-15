/**
 * Datos de demostración: dulcería colombiana, un vendedor, una semana de ventas
 * que supera el inventario del celular. Todo sale de las funciones reales de la
 * app del celular (`buildMobileWorkdays`, `parseInventorySnapshot`); aquí solo
 * están los datos de entrada. Ver `docs/DATOS-DEMO.md`.
 *
 * Importes en centésimas, como en toda la app: $400 = 40 000.
 */
import type { PaymentMethod, SaleDetail } from '../types';
import type { VisitOutcome, WorkdayExport, WorkerProfile } from '../types/workforce';
import {
  buildMobileWorkdays, parseInventorySnapshot,
  type InventorySnapshot, type MobileSale, type SnapshotStore,
} from '../utils/mobileWorkday';
import type { RouteStore } from '../utils/routeStores';
import type { WorkerStoreReport } from '../utils/workerStoreReports';

/** Hoy es 2026-12-15 y no tiene jornada: la semana va del 8 al 14. */
export const DEMO_TODAY = '2026-12-15';
export const DEMO_DAYS = [
  '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14',
] as const;

/** Momento en que el celular arma los archivos: la noche de ayer (hora de Colombia). */
export const DEMO_EXPORT_AT = '2026-12-15T02:00:00.000Z';
/** Fecha de generación del inventario que se cargó en el celular. */
export const DEMO_INVENTORY_DATE = '2026-12-07';

/** Mismo criterio que el PC y el celular: letras, números, punto, guion y guion bajo. */
export const WORKER_ID_RULE = /^[A-Za-z0-9._-]+$/;

export const DEMO_WORKER: WorkerProfile = {
  id: 'camilo.demo',
  name: 'Camilo Restrepo (demo)',
  role: 'Vendedor de ruta',
};
export const DEMO_DEVICE_ID = `movil-${DEMO_WORKER.id}`;
export const DEMO_BUSINESS = 'Dulcería Demo';

export type Sku = 'BON' | 'JET' | 'TRU' | 'COF' | 'ARE' | 'COC' | 'BOC' | 'MAN' | 'SUP' | 'JUM';

export interface DemoProduct {
  sku: Sku;
  name: string;
  category: string;
  /** En pesos. */
  cost: number;
  /** En pesos. */
  price: number;
  /** Existencias que tenía el celular (y el PC) al empezar la semana. */
  stock: number;
  stockMin: number;
}

/** Nombres genéricos de producto; los precios son de referencia, no de lista oficial. */
export const DEMO_PRODUCTS: DemoProduct[] = [
  { sku: 'BON', name: 'Bon Bon Bum fresa unidad', category: 'Chicles y bombones', cost: 280, price: 400, stock: 60, stockMin: 10 },
  { sku: 'JET', name: 'Chocolatina Jet 12 g', category: 'Chocolatinas', cost: 450, price: 650, stock: 40, stockMin: 8 },
  { sku: 'TRU', name: 'Gomas Trululú 80 g', category: 'Gomas y masmelos', cost: 1500, price: 2200, stock: 30, stockMin: 6 },
  { sku: 'COF', name: 'Colombina Coffee Delight unidad', category: 'Caramelos', cost: 150, price: 250, stock: 80, stockMin: 15 },
  { sku: 'ARE', name: 'Arequipe 250 g', category: 'Dulces tradicionales', cost: 3800, price: 5500, stock: 12, stockMin: 3 },
  { sku: 'COC', name: 'Cocada unidad', category: 'Dulces tradicionales', cost: 800, price: 1300, stock: 25, stockMin: 5 },
  { sku: 'BOC', name: 'Bocadillo veleño 100 g', category: 'Dulces tradicionales', cost: 1400, price: 2200, stock: 24, stockMin: 5 },
  { sku: 'MAN', name: 'Maní confitado 50 g', category: 'Confitería', cost: 900, price: 1500, stock: 30, stockMin: 6 },
  { sku: 'SUP', name: 'Supercoco unidad', category: 'Caramelos', cost: 700, price: 1100, stock: 40, stockMin: 8 },
  { sku: 'JUM', name: 'Jumbo Jet 30 g', category: 'Chocolatinas', cost: 1100, price: 1700, stock: 20, stockMin: 4 },
];

/** Código de barras EAN-13 válido, de prueba (prefijo 770 = Colombia, empresa ficticia 99). */
export function demoBarcode(index: number): string {
  const body = `77099000${String(index + 1).padStart(4, '0')}`;
  const sum = [...body].reduce((total, digit, position) => total + Number(digit) * (position % 2 === 0 ? 1 : 3), 0);
  return body + String((10 - (sum % 10)) % 10);
}

export const barcodeOf = (sku: Sku): string =>
  demoBarcode(DEMO_PRODUCTS.findIndex(product => product.sku === sku));
export const productOf = (sku: Sku): DemoProduct => DEMO_PRODUCTS.find(product => product.sku === sku)!;

/** Pesos a la unidad interna de la app (centésimas). */
export const cents = (pesos: number): number => pesos * 100;

/** Tiendas ficticias de la ruta. El número es el `customer_id` que daría el PC. */
export const DEMO_STORES: (SnapshotStore & { id: string })[] = [
  { id: '9001', customer_id: 9001, worker_id: DEMO_WORKER.id, name: 'Tienda La Esperanza', address: 'Calle 12 # 5-30, Bogotá', latitude: 4.6021, longitude: -74.0702 },
  { id: '9002', customer_id: 9002, worker_id: DEMO_WORKER.id, name: 'Miscelánea El Vecino', address: 'Carrera 7 # 22-15, Bogotá', latitude: 4.6153, longitude: -74.0688 },
  { id: '9003', customer_id: 9003, worker_id: DEMO_WORKER.id, name: 'Minimercado San José', address: 'Calle 45 # 13-40, Bogotá', latitude: 4.6377, longitude: -74.0651 },
  { id: '9004', customer_id: 9004, worker_id: DEMO_WORKER.id, name: 'Supertienda Doña Rosa', address: 'Carrera 30 # 8-72, Bogotá', latitude: 4.6089, longitude: -74.0856 },
];

const routeStores: RouteStore[] = DEMO_STORES.map(store => ({
  id: store.id,
  name: store.name,
  address: (store.address ?? '').split(',')[0],
  municipality: 'Bogotá',
  coordinates: [store.latitude ?? 0, store.longitude ?? 0],
}));

// ---------- Plan de ventas ----------

interface PlannedSale {
  /** Hora de Colombia. */
  time: string;
  store: 0 | 1 | 2 | 3;
  lines: [Sku, number][];
  pay: PaymentMethod;
  /** Descuento en pesos sobre la primera línea. */
  discount?: number;
  cancelled?: boolean;
}

interface PlannedVisit {
  store: 0 | 1 | 2 | 3;
  outcome: VisitOutcome;
  reason?: 'closed' | 'has_stock' | 'price' | 'owner_absent' | 'other';
  notes: string;
  time: string;
}

interface PlannedDay {
  date: (typeof DEMO_DAYS)[number];
  sales: PlannedSale[];
  /** Visitas sin venta. */
  visits: PlannedVisit[];
}

export const DEMO_PLAN: PlannedDay[] = [
  {
    date: '2026-12-08',
    sales: [
      { time: '08:40', store: 0, lines: [['BON', 12], ['JET', 6], ['COF', 10]], pay: 'cash' },
      { time: '10:15', store: 1, lines: [['ARE', 3], ['BOC', 4], ['MAN', 6]], pay: 'transfer' },
      { time: '12:30', store: 2, lines: [['BON', 10], ['SUP', 8], ['JUM', 5]], pay: 'cash' },
    ],
    visits: [{ store: 3, outcome: 'closed', notes: 'Local cerrado', time: '14:00' }],
  },
  {
    date: '2026-12-09',
    sales: [
      { time: '08:55', store: 3, lines: [['BON', 14], ['JET', 8], ['TRU', 5]], pay: 'cash' },
      { time: '10:40', store: 0, lines: [['COF', 12], ['COC', 5], ['MAN', 8]], pay: 'cash' },
      { time: '13:05', store: 1, lines: [['ARE', 4], ['JUM', 6], ['JET', 5]], pay: 'transfer' },
      { time: '15:20', store: 2, lines: [['BOC', 6], ['SUP', 6], ['BON', 8]], pay: 'cash' },
    ],
    visits: [],
  },
  {
    date: '2026-12-10',
    sales: [
      { time: '09:10', store: 2, lines: [['BON', 16], ['JET', 7], ['COF', 14]], pay: 'cash' },
      { time: '11:00', store: 3, lines: [['ARE', 3], ['COC', 6], ['BOC', 7]], pay: 'transfer' },
      { time: '14:25', store: 0, lines: [['MAN', 9], ['JUM', 6], ['SUP', 5]], pay: 'cash' },
      // Venta anulada en el celular: el PC la deja en «omitidas», no en rechazos.
      { time: '15:10', store: 1, lines: [['BON', 5]], pay: 'cash', cancelled: true },
    ],
    visits: [{ store: 1, outcome: 'no_sale', reason: 'has_stock', notes: 'Todavía tiene mercancía', time: '15:30' }],
  },
  {
    date: '2026-12-11',
    sales: [
      { time: '08:45', store: 1, lines: [['BON', 15], ['JET', 9], ['TRU', 6]], pay: 'cash' },
      { time: '10:30', store: 3, lines: [['COF', 16], ['COC', 4], ['SUP', 7]], pay: 'transfer' },
      { time: '12:50', store: 0, lines: [['ARE', 2], ['BOC', 5], ['MAN', 7]], pay: 'cash' },
      { time: '16:00', store: 2, lines: [['JUM', 7], ['BON', 9], ['JET', 6]], pay: 'cash' },
    ],
    visits: [],
  },
  {
    date: '2026-12-12',
    sales: [
      { time: '09:00', store: 0, lines: [['BON', 12], ['COF', 12], ['TRU', 4]], pay: 'cash', discount: 1000 },
      { time: '11:20', store: 2, lines: [['JET', 8], ['COC', 3], ['MAN', 5]], pay: 'transfer' },
      { time: '14:00', store: 1, lines: [['ARE', 2], ['SUP', 6], ['BOC', 6]], pay: 'cash' },
    ],
    visits: [{ store: 3, outcome: 'no_sale', reason: 'owner_absent', notes: 'No estaba el dueño', time: '15:45' }],
  },
  {
    date: '2026-12-13',
    sales: [
      { time: '09:30', store: 3, lines: [['BON', 10], ['JUM', 5], ['SUP', 4]], pay: 'cash' },
      { time: '11:45', store: 1, lines: [['JET', 5], ['COF', 10], ['TRU', 3]], pay: 'cash' },
    ],
    visits: [{ store: 0, outcome: 'closed', notes: 'Cerrado por ser domingo', time: '13:00' }],
  },
  {
    date: '2026-12-14',
    sales: [
      { time: '08:50', store: 2, lines: [['BON', 8], ['TRU', 4], ['COC', 3]], pay: 'cash' },
      { time: '10:10', store: 0, lines: [['ARE', 2], ['JUM', 3], ['MAN', 4]], pay: 'cash' },
      { time: '13:30', store: 3, lines: [['BOC', 5], ['JET', 4], ['COF', 8]], pay: 'transfer' },
      { time: '15:45', store: 1, lines: [['SUP', 6], ['MAN', 2], ['BON', 3]], pay: 'cash' },
    ],
    visits: [],
  },
];

/** Hora de Colombia a UTC (el celular guarda `created_at` en UTC). */
const utc = (date: string, time: string): string =>
  new Date(Date.parse(`${date}T${time}:00-05:00`)).toISOString();

// ---------- Salidas ----------

/** Inventario que se carga en el celular («Inventario_*.json»). */
export function buildInventory(): InventorySnapshot {
  const snapshot = {
    type: 'inventory_snapshot',
    schema_version: 1,
    generated_on: DEMO_INVENTORY_DATE,
    applied_shift_ids: [],
    products: DEMO_PRODUCTS.map(product => ({
      barcode: barcodeOf(product.sku),
      name: product.name,
      stock: product.stock,
      price: cents(product.price),
    })),
    route_stores: DEMO_STORES.map(({ id: _id, ...store }) => store),
  };
  // Pasa por el mismo validador que usa el celular al cargarlo.
  return parseInventorySnapshot(snapshot);
}

export function buildMobileSales(): MobileSale[] {
  const barcodes: Record<number, string> = {};
  DEMO_PRODUCTS.forEach((product, index) => { barcodes[index + 1] = barcodeOf(product.sku); });
  const flat = DEMO_PLAN
    .flatMap(day => day.sales.map(planned => ({ day: day.date, planned })))
    .sort((a, b) => utc(a.day, a.planned.time).localeCompare(utc(b.day, b.planned.time)));

  return flat.map(({ day, planned }, index): MobileSale => {
    const id = index + 1;
    const items = planned.lines.map(([sku, quantity], line) => {
      const price = cents(productOf(sku).price);
      const discount = line === 0 && planned.discount ? cents(planned.discount) : 0;
      return {
        id: line + 1, sale_id: id,
        variant_id: DEMO_PRODUCTS.findIndex(product => product.sku === sku) + 1,
        quantity, unit_price: price, unit_cost: cents(productOf(sku).cost),
        discount, tax: 0, subtotal: price * quantity - discount,
      };
    });
    const subtotal = items.reduce((total, item) => total + item.unit_price * item.quantity, 0);
    const total = items.reduce((totalSoFar, item) => totalSoFar + item.subtotal, 0);
    const createdAt = utc(day, planned.time);
    const sale = {
      id, store_id: DEMO_STORES[planned.store].id, customer_id: null,
      subtotal, tax: 0, discount: subtotal - total, total,
      status: planned.cancelled ? 'cancelled' : 'completed',
      notes: null, courtesy_reason: null,
      cash_received: planned.pay === 'cash' ? total : null,
      change_given: planned.pay === 'cash' ? 0 : null,
      created_by: DEMO_WORKER.name, created_at: createdAt,
      voided_at: planned.cancelled ? createdAt : null,
      void_reason: planned.cancelled ? 'Cliente se arrepintió' : null,
      voided_by: planned.cancelled ? DEMO_WORKER.name : null,
      items,
      payments: [{ id: 1, sale_id: id, method: planned.pay, amount: total }],
      item_names: items.map((item, line) => ({
        item_id: item.id, product_name: productOf(planned.lines[line][0]).name, sku: null, attributes: {},
      })),
    } as unknown as SaleDetail;
    return { sale, barcodes };
  });
}

export function buildReports(): WorkerStoreReport[] {
  return DEMO_PLAN.flatMap(day => day.visits.map((visit): WorkerStoreReport => ({
    worker_id: DEMO_WORKER.id,
    store_id: DEMO_STORES[visit.store].id,
    report_date: day.date,
    outcome: visit.outcome,
    no_sale_reason: visit.outcome === 'no_sale' ? visit.reason ?? 'other' : null,
    sales_total: 0,
    notes: visit.notes,
    submitted_at: utc(day.date, visit.time),
  })));
}

/** Una jornada por día, igual que las arma el celular al cerrar. */
export function buildDemoWorkdays(): WorkdayExport[] {
  return buildMobileWorkdays({
    worker: DEMO_WORKER,
    sales: buildMobileSales(),
    reports: buildReports(),
    stores: routeStores,
    now: new Date(DEMO_EXPORT_AT),
  });
}

/** Configuración del vendedor (`Configuracion_*.json`) para la carpeta de Drive. */
export const buildSetupFile = () => ({
  format: 'cashflow-worker-setup',
  format_version: 1,
  worker: { id: DEMO_WORKER.id, name: DEMO_WORKER.name },
  admin_email: null,
  business_name: DEMO_BUSINESS,
  business_phone: '',
});

// ---------- Resultados esperados ----------

export interface DayResult {
  date: string;
  visits: number;
  salesCount: number;
  cancelled: number;
  total: number;
  units: number;
}

export interface ProductResult {
  sku: Sku;
  barcode: string;
  name: string;
  stock: number;
  sold: number;
  balance: number;
  /** Unidades vendidas por encima de las existencias. */
  shortfall: number;
  revenue: number;
  /** Primer día en que lo vendido acumulado superó las existencias. */
  firstOverDay: string | null;
}

export interface ExpectedResults {
  days: DayResult[];
  products: ProductResult[];
  totals: { sales: number; cancelled: number; units: number; revenue: number; visits: number };
  overProducts: number;
}

/** Calcula, a partir de las jornadas ya armadas, lo que debe verse al importarlas. */
export function expectedResults(workdays: WorkdayExport[]): ExpectedResults {
  const ordered = [...workdays].sort((a, b) => a.shift.opened_at.localeCompare(b.shift.opened_at));
  const running = new Map<string, number>();
  const sold = new Map<string, number>();
  const revenue = new Map<string, number>();
  const firstOver = new Map<string, string>();

  const days = ordered.map((workday): DayResult => {
    const date = workday.shift.opened_at.slice(0, 10);
    const completed = workday.sales.filter(sale => sale.status === 'completed');
    for (const sale of completed) {
      for (const line of sale.items) {
        const total = (running.get(line.barcode) ?? 0) + line.quantity;
        running.set(line.barcode, total);
        sold.set(line.barcode, total);
        revenue.set(line.barcode, (revenue.get(line.barcode) ?? 0) + line.subtotal);
        const product = DEMO_PRODUCTS.find(item => barcodeOf(item.sku) === line.barcode);
        if (product && total > product.stock && !firstOver.has(line.barcode)) firstOver.set(line.barcode, date);
      }
    }
    return {
      date,
      visits: workday.visits.length,
      salesCount: completed.length,
      cancelled: workday.sales.length - completed.length,
      total: completed.reduce((total, sale) => total + sale.total, 0),
      units: completed.reduce((total, sale) => total + sale.items.reduce((sum, item) => sum + item.quantity, 0), 0),
    };
  });

  const products = DEMO_PRODUCTS.map((product): ProductResult => {
    const barcode = barcodeOf(product.sku);
    const quantity = sold.get(barcode) ?? 0;
    return {
      sku: product.sku, barcode, name: product.name, stock: product.stock, sold: quantity,
      balance: product.stock - quantity, shortfall: Math.max(0, quantity - product.stock),
      revenue: revenue.get(barcode) ?? 0, firstOverDay: firstOver.get(barcode) ?? null,
    };
  });

  return {
    days,
    products,
    totals: {
      sales: days.reduce((total, day) => total + day.salesCount, 0),
      cancelled: days.reduce((total, day) => total + day.cancelled, 0),
      units: days.reduce((total, day) => total + day.units, 0),
      revenue: days.reduce((total, day) => total + day.total, 0),
      visits: days.reduce((total, day) => total + day.visits, 0),
    },
    overProducts: products.filter(product => product.shortfall > 0).length,
  };
}

const money = (value: number): string =>
  `$${new Intl.NumberFormat('es-CO').format(Math.round(value / 100))}`;

/** Tablas en Markdown para `docs/DATOS-DEMO.md`. */
export function resultsMarkdown(results: ExpectedResults): string {
  const lines: string[] = [];
  lines.push('**Por día** (ventas completadas; las anuladas no cuentan):', '');
  lines.push('| Día | Visitas | Ventas | Anuladas | Unidades | Total vendido |', '|---|---:|---:|---:|---:|---:|');
  for (const day of results.days) {
    lines.push(`| ${day.date} | ${day.visits} | ${day.salesCount} | ${day.cancelled} | ${day.units} | ${money(day.total)} |`);
  }
  const { totals } = results;
  lines.push(`| **Semana** | **${totals.visits}** | **${totals.sales}** | **${totals.cancelled}** | **${totals.units}** | **${money(totals.revenue)}** |`, '');
  lines.push('**Por producto** (existencias del inventario cargado contra lo vendido en la semana):', '');
  lines.push(
    '| Producto | Código de barras | Existencias | Vendido | Queda | Faltante | Se pasa desde | Ingreso |',
    '|---|---|---:|---:|---:|---:|---|---:|',
  );
  for (const product of results.products) {
    lines.push(
      `| ${product.name} | ${product.barcode} | ${product.stock} | ${product.sold} | ${product.balance} | `
      + `${product.shortfall || '-'} | ${product.firstOverDay ?? '-'} | ${money(product.revenue)} |`,
    );
  }
  lines.push('', `Productos que se pasan del inventario: **${results.overProducts} de ${results.products.length}**.`);
  return lines.join('\n');
}
