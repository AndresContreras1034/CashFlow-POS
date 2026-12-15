/**
 * Escenario de demostración «equipo»: 5 vendedores de ruta, 30 tiendas ficticias
 * en municipios del Tequendama (Cundinamarca) y una jornada firmada por
 * vendedor. Todo sale de las funciones reales de la app del celular
 * (`buildMobileWorkdays`); aquí solo están los datos de entrada.
 * Ver `scripts/demo-equipo.ts`.
 *
 * Importes en centésimas, como en toda la app: $400 = 40 000.
 */
import { createHash } from 'node:crypto';
import type { PaymentMethod, SaleDetail } from '../types';
import type { VisitOutcome, WorkdayExport, WorkerProfile } from '../types/workforce';
import { buildMobileWorkdays, type MobileSale } from '../utils/mobileWorkday';
import type { RouteStore } from '../utils/routeStores';
import type { WorkerStoreReport } from '../utils/workerStoreReports';
import { DEMO_PRODUCTS, barcodeOf, cents, productOf, type Sku } from './datosDemo';

export const EQUIPO_DAY = '2026-12-15';
export const EQUIPO_BUSINESS = 'Dulcería Demo';
export const FIRST_STORE_ID = 9101;

/** Centros urbanos aproximados (latitud, longitud) y radio máximo aceptado, en metros. */
export const MUNICIPIOS = {
  'La Mesa': { center: [4.633, -74.464], radius: 1200 },
  'Tena': { center: [4.655, -74.389], radius: 1000 },
  'San Antonio del Tequendama': { center: [4.616, -74.351], radius: 1000 },
  'Mesitas del Colegio': { center: [4.58, -74.437], radius: 1200 },
  'Anapoima': { center: [4.5513, -74.5363], radius: 1000 },
} as const satisfies Record<string, { center: readonly [number, number]; radius: number }>;
export type Municipio = keyof typeof MUNICIPIOS;

export interface EquipoStore {
  id: number;
  name: string;
  /** Calle y barrio; el municipio se agrega al final (el PC toma el municipio de lo que va tras la última coma). */
  street: string;
  municipio: Municipio;
  /** Desplazamiento respecto al centro, en milésimas de grado (≈ 111 m cada una). */
  dLat: number;
  dLng: number;
  phone: string;
}

const s = (
  n: number, name: string, street: string, municipio: Municipio, dLat: number, dLng: number,
): EquipoStore => ({ id: FIRST_STORE_ID + n - 1, name, street, municipio, dLat, dLng, phone: `31055502${String(n).padStart(2, '0')}` });

export const EQUIPO_STORES: EquipoStore[] = [
  // La Mesa (andrea: 1-6; brayan: 7-9)
  s(1, 'Tienda Doña Lucía', 'Carrera 21 # 8-45, Barrio Centro', 'La Mesa', 0.0004, -0.0006),
  s(2, 'Miscelánea El Progreso', 'Calle 9 # 22-10, Barrio San Isidro', 'La Mesa', 0.0022, -0.0030),
  s(3, 'Supertienda Los Naranjos', 'Carrera 24 # 12-31, Barrio Los Naranjos', 'La Mesa', 0.0035, 0.0018),
  s(4, 'Minimercado La Cascada', 'Calle 14 # 19-62, Barrio El Carmen', 'La Mesa', -0.0018, 0.0026),
  s(5, 'Tienda El Paso Real', 'Carrera 18 # 6-27, Barrio La Esperanza', 'La Mesa', -0.0032, -0.0021),
  s(6, 'Víveres Don Aníbal', 'Calle 7 # 25-18, Barrio Cabecera', 'La Mesa', 0.0012, 0.0040),
  s(7, 'Abarrotes La Ceiba', 'Carrera 20 # 15-40, Barrio Santa Rita', 'La Mesa', -0.0006, -0.0042),
  s(8, 'Tienda La Bendición', 'Calle 11 # 17-09, Barrio El Triunfo', 'La Mesa', 0.0041, -0.0012),
  s(9, 'Autoservicio Mi Pueblo', 'Carrera 22 # 10-55, Barrio Centro', 'La Mesa', -0.0027, 0.0007),
  // Tena (camila: 10-15)
  s(10, 'Tienda La Cabaña', 'Carrera 3 # 4-12, Barrio Centro', 'Tena', 0.0005, 0.0003),
  s(11, 'Miscelánea Villa Nueva', 'Calle 5 # 2-30, Barrio Villa Nueva', 'Tena', 0.0023, -0.0025),
  s(12, 'Supertienda El Cafetal', 'Carrera 5 # 6-44, Barrio El Cafetal', 'Tena', -0.0019, 0.0030),
  s(13, 'Minimercado Don Eliseo', 'Calle 3 # 4-71, Barrio La Playa', 'Tena', -0.0031, -0.0014),
  s(14, 'Tienda Los Alpes', 'Carrera 2 # 7-18, Barrio Los Alpes', 'Tena', 0.0036, 0.0021),
  s(15, 'Víveres La Fortuna', 'Calle 6 # 5-09, Barrio La Fortuna', 'Tena', 0.0010, 0.0041),
  // San Antonio del Tequendama (diego: 16-21)
  s(16, 'Tienda El Salto', 'Carrera 4 # 5-20, Barrio Centro', 'San Antonio del Tequendama', 0.0003, 0.0005),
  s(17, 'Miscelánea Las Delicias', 'Calle 6 # 3-41, Barrio Las Delicias', 'San Antonio del Tequendama', 0.0020, -0.0028),
  s(18, 'Minimercado La Ruta', 'Carrera 6 # 7-15, Barrio La Ruta', 'San Antonio del Tequendama', -0.0021, 0.0027),
  s(19, 'Supertienda Sol y Luna', 'Calle 4 # 6-58, Barrio El Mirador', 'San Antonio del Tequendama', -0.0030, -0.0016),
  s(20, 'Tienda Doña Marleny', 'Carrera 3 # 8-02, Barrio San José', 'San Antonio del Tequendama', 0.0034, 0.0019),
  s(21, 'Abarrotes El Mirador', 'Calle 8 # 5-37, Barrio Pueblo Nuevo', 'San Antonio del Tequendama', 0.0008, 0.0038),
  // Mesitas del Colegio (erika: 22-27)
  s(22, 'Tienda La Perla', 'Carrera 5 # 6-14, Barrio Centro', 'Mesitas del Colegio', 0.0002, -0.0004),
  s(23, 'Miscelánea Los Pinos', 'Calle 7 # 4-26, Barrio Los Pinos', 'Mesitas del Colegio', 0.0024, -0.0029),
  s(24, 'Minimercado Villa Esperanza', 'Carrera 7 # 8-50, Barrio Villa Esperanza', 'Mesitas del Colegio', -0.0017, 0.0031),
  s(25, 'Víveres El Porvenir', 'Calle 5 # 3-63, Barrio El Porvenir', 'Mesitas del Colegio', -0.0033, -0.0013),
  s(26, 'Supertienda Doña Gilma', 'Carrera 4 # 9-31, Barrio La Floresta', 'Mesitas del Colegio', 0.0037, 0.0016),
  s(27, 'Tienda Don Rafa', 'Calle 9 # 6-08, Barrio San Rafael', 'Mesitas del Colegio', 0.0011, 0.0043),
  // Anapoima (brayan: 28-30)
  s(28, 'Tienda El Palmar', 'Carrera 4 # 3-19, Barrio Centro', 'Anapoima', 0.0004, 0.0002),
  s(29, 'Miscelánea Los Mangos', 'Calle 5 # 5-44, Barrio Los Mangos', 'Anapoima', 0.0021, -0.0026),
  s(30, 'Minimercado La Quinta', 'Carrera 6 # 2-37, Barrio La Quinta', 'Anapoima', -0.0020, 0.0029),
];

export const storeAddress = (store: EquipoStore): string => `${store.street}, ${store.municipio} (Cundinamarca)`;
export const storeCoords = (store: EquipoStore): [number, number] => {
  const [lat, lng] = MUNICIPIOS[store.municipio].center;
  return [Math.round((lat + store.dLat) * 1e6) / 1e6, Math.round((lng + store.dLng) * 1e6) / 1e6];
};
const storeById = (id: number): EquipoStore => EQUIPO_STORES.find(store => store.id === id)!;

// ---------- Vendedores ----------

export interface EquipoMember {
  worker: WorkerProfile & { role: string };
  deviceId: string;
  /** Primer id de tienda y cuántas (en orden de EQUIPO_STORES). */
  storeIds: number[];
  /** Hora de Colombia en que el celular arma el archivo. */
  exportTime: string;
  visits: PlannedVisit[];
}

export interface PlannedVisit {
  /** Posición de la tienda dentro de las del vendedor (0-5). */
  store: number;
  /** Llegada y duración de la visita, hora de Colombia. */
  arrive: string;
  minutes: number;
  /** Con venta: líneas y medio de pago. */
  lines?: [Sku, number][];
  pay?: PaymentMethod;
  /** Sin venta: motivo. */
  outcome?: VisitOutcome;
  reason?: 'closed' | 'has_stock' | 'price' | 'owner_absent' | 'other';
  notes?: string;
}

const ids = (from: number, count: number): number[] =>
  Array.from({ length: count }, (_, index) => FIRST_STORE_ID + from - 1 + index);

export const EQUIPO: EquipoMember[] = [
  {
    worker: { id: 'andrea.demo', name: 'Andrea Moreno Pinzón', role: 'Vendedor' },
    deviceId: 'movil-andrea.demo', storeIds: ids(1, 6), exportTime: '17:42',
    visits: [
      { store: 0, arrive: '07:40', minutes: 22, lines: [['BON', 8], ['JET', 5], ['COF', 10]], pay: 'cash' },
      { store: 1, arrive: '08:35', minutes: 25, lines: [['ARE', 3], ['BOC', 4], ['MAN', 6]], pay: 'transfer' },
      { store: 2, arrive: '09:30', minutes: 8, outcome: 'closed', reason: 'closed', notes: 'Local cerrado por calamidad familiar' },
      { store: 3, arrive: '10:25', minutes: 20, lines: [['SUP', 8], ['JUM', 5], ['COC', 4]], pay: 'cash' },
      { store: 4, arrive: '11:30', minutes: 24, lines: [['BON', 6], ['TRU', 4], ['MAN', 5]], pay: 'cash' },
      { store: 5, arrive: '13:50', minutes: 18, lines: [['ARE', 2], ['BOC', 3], ['COF', 8]], pay: 'transfer' },
    ],
  },
  {
    worker: { id: 'brayan.demo', name: 'Brayan Cifuentes Rojas', role: 'Vendedor' },
    deviceId: 'movil-brayan.demo', storeIds: [...ids(7, 3), ...ids(28, 3)], exportTime: '17:55',
    visits: [
      { store: 0, arrive: '07:50', minutes: 20, lines: [['BON', 10], ['JET', 6], ['SUP', 6]], pay: 'cash' },
      { store: 1, arrive: '08:45', minutes: 22, lines: [['ARE', 2], ['COC', 5], ['MAN', 6]], pay: 'cash' },
      { store: 2, arrive: '09:40', minutes: 10, outcome: 'no_sale', reason: 'has_stock', notes: 'Todavía tiene mercancía del pedido anterior' },
      { store: 3, arrive: '11:10', minutes: 21, lines: [['BOC', 5], ['JUM', 4], ['TRU', 3]], pay: 'transfer' },
      { store: 4, arrive: '12:20', minutes: 23, lines: [['BON', 7], ['COF', 12], ['MAN', 4]], pay: 'cash' },
      { store: 5, arrive: '14:05', minutes: 19, lines: [['ARE', 3], ['SUP', 7], ['JET', 4]], pay: 'cash' },
    ],
  },
  {
    worker: { id: 'camila.demo', name: 'Camila Suárez Vargas', role: 'Vendedor' },
    deviceId: 'movil-camila.demo', storeIds: ids(10, 6), exportTime: '17:30',
    visits: [
      { store: 0, arrive: '08:00', minutes: 24, lines: [['BON', 8], ['COF', 14], ['BOC', 5]], pay: 'cash' },
      { store: 1, arrive: '09:05', minutes: 22, lines: [['JET', 7], ['TRU', 5], ['MAN', 6]], pay: 'transfer' },
      { store: 2, arrive: '10:05', minutes: 9, outcome: 'no_sale', reason: 'owner_absent', notes: 'No estaba el dueño; vuelve el jueves' },
      { store: 3, arrive: '11:15', minutes: 21, lines: [['ARE', 3], ['JUM', 6], ['SUP', 5]], pay: 'cash' },
      { store: 4, arrive: '12:25', minutes: 20, lines: [['BON', 6], ['COC', 4], ['MAN', 5]], pay: 'cash' },
    ],
  },
  {
    worker: { id: 'diego.demo', name: 'Diego Bernal Ortiz', role: 'Vendedor' },
    deviceId: 'movil-diego.demo', storeIds: ids(16, 6), exportTime: '18:10',
    visits: [
      { store: 0, arrive: '07:45', minutes: 23, lines: [['BON', 5], ['JET', 8], ['COF', 12]], pay: 'cash' },
      { store: 1, arrive: '08:50', minutes: 21, lines: [['ARE', 2], ['BOC', 6], ['JUM', 5]], pay: 'transfer' },
      { store: 2, arrive: '09:55', minutes: 7, outcome: 'closed', reason: 'closed', notes: 'Cerrado, no hay nadie atendiendo' },
      { store: 3, arrive: '10:50', minutes: 25, lines: [['TRU', 4], ['SUP', 8], ['MAN', 7]], pay: 'cash' },
      { store: 4, arrive: '12:10', minutes: 11, outcome: 'no_sale', reason: 'has_stock', notes: 'Tiene bastante mercancía, pide visita la próxima semana' },
      { store: 5, arrive: '14:00', minutes: 20, lines: [['COC', 6], ['BOC', 4], ['JET', 5]], pay: 'cash' },
    ],
  },
  {
    worker: { id: 'erika.demo', name: 'Erika Quintero Mejía', role: 'Vendedor' },
    deviceId: 'movil-erika.demo', storeIds: ids(22, 6), exportTime: '18:25',
    visits: [
      { store: 0, arrive: '07:35', minutes: 22, lines: [['BON', 9], ['COF', 16], ['SUP', 6]], pay: 'cash' },
      { store: 1, arrive: '08:30', minutes: 20, lines: [['ARE', 3], ['MAN', 5], ['JUM', 4]], pay: 'transfer' },
      { store: 2, arrive: '09:35', minutes: 24, lines: [['JET', 7], ['TRU', 6], ['COC', 5]], pay: 'cash' },
      { store: 3, arrive: '10:45', minutes: 9, outcome: 'no_sale', reason: 'price', notes: 'Dice que el arequipe le queda caro' },
      { store: 4, arrive: '11:50', minutes: 21, lines: [['BOC', 4], ['SUP', 5], ['BON', 4]], pay: 'cash' },
      { store: 5, arrive: '13:40', minutes: 19, lines: [['ARE', 2], ['JUM', 6], ['COF', 8]], pay: 'transfer' },
    ],
  },
];

export const memberStores = (member: EquipoMember): EquipoStore[] => member.storeIds.map(storeById);

// ---------- Claves de celular de prueba ----------

/** Semilla fija por vendedor: no es un secreto, solo sirve para la demo. */
export const memberSeed = (member: EquipoMember): Buffer =>
  createHash('sha256').update(`cashflow-pos-celular-de-prueba-equipo-${member.worker.id}`).digest();

// ---------- Armado de la jornada ----------

const utc = (time: string, date = EQUIPO_DAY): string => new Date(Date.parse(`${date}T${time}:00-05:00`)).toISOString();
const addMinutes = (time: string, minutes: number): string => {
  const [h, m] = time.split(':').map(Number);
  const total = h * 60 + m + minutes;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};
const bogotaStamp = (time: string, seconds = 0, date = EQUIPO_DAY): string => `${date}T${time}:${String(seconds).padStart(2, '0')}-05:00`;

export interface MemberBuild {
  workday: WorkdayExport;
  /** Para el verificador de coordenadas. */
  visitPoints: { visitId: string; storeId: number; latitude: number; longitude: number }[];
}

export function buildMemberWorkday(
  member: EquipoMember, day: string = EQUIPO_DAY, plan: PlannedVisit[] = member.visits,
): MemberBuild {
  const stores = memberStores(member);
  const barcodes: Record<number, string> = {};
  DEMO_PRODUCTS.forEach((product, index) => { barcodes[index + 1] = barcodeOf(product.sku); });

  const sales: MobileSale[] = [];
  const reports: WorkerStoreReport[] = [];
  plan.forEach(visit => {
    const store = stores[visit.store];
    if (visit.lines) {
      const id = sales.length + 1;
      const items = visit.lines.map(([sku, quantity], line) => {
        const price = cents(productOf(sku).price);
        return {
          id: line + 1, sale_id: id,
          variant_id: DEMO_PRODUCTS.findIndex(product => product.sku === sku) + 1,
          quantity, unit_price: price, unit_cost: cents(productOf(sku).cost),
          discount: 0, tax: 0, subtotal: price * quantity,
        };
      });
      const total = items.reduce((sum, item) => sum + item.subtotal, 0);
      const createdAt = utc(addMinutes(visit.arrive, 7), day);
      sales.push({
        barcodes,
        sale: {
          id, store_id: String(store.id), customer_id: null,
          subtotal: total, tax: 0, discount: 0, total, status: 'completed',
          notes: null, courtesy_reason: null,
          cash_received: visit.pay === 'cash' ? total : null,
          change_given: visit.pay === 'cash' ? 0 : null,
          created_by: member.worker.name, created_at: createdAt,
          voided_at: null, void_reason: null, voided_by: null,
          items,
          payments: [{ id: 1, sale_id: id, method: visit.pay!, amount: total }],
          item_names: items.map((item, line) => ({
            item_id: item.id, product_name: productOf(visit.lines![line][0]).name, sku: null, attributes: {},
          })),
        } as unknown as SaleDetail,
      });
    } else {
      reports.push({
        worker_id: member.worker.id,
        store_id: String(store.id),
        report_date: day,
        outcome: visit.outcome ?? 'no_sale',
        no_sale_reason: visit.outcome === 'no_sale' ? visit.reason ?? 'other' : null,
        sales_total: 0,
        notes: visit.notes ?? '',
        submitted_at: utc(addMinutes(visit.arrive, 4), day),
      });
    }
  });

  const routeStores: RouteStore[] = stores.map(store => ({
    id: String(store.id), name: store.name, address: store.street,
    municipality: store.municipio, coordinates: storeCoords(store),
  }));
  const lastPlanned = plan[plan.length - 1];
  const exportTime = day === EQUIPO_DAY ? member.exportTime : addMinutes(lastPlanned.arrive, lastPlanned.minutes + 30);
  const exportAt = new Date(Date.parse(`${bogotaStamp(exportTime, 0, day)}`));
  const [workday] = buildMobileWorkdays({ worker: member.worker, sales, reports, stores: routeStores, now: exportAt });

  // El celular de producción todavía no guarda la salida ni el GPS de cada visita;
  // aquí se completan para que el PC no avise «sin hora de salida».
  const visitPoints: MemberBuild['visitPoints'] = [];
  workday.visits.forEach(visit => {
    const planned = plan.find(item => `TDA:${stores[item.store].id}` === visit.customer_key)!;
    const store = stores[planned.store];
    const [lat, lng] = storeCoords(store);
    // Unos 15-35 m de la tienda (0.00015° ≈ 17 m), distinto por visita.
    const nudge = ((planned.store * 7 + planned.minutes) % 5 - 2) * 0.00012;
    const point = { latitude: Math.round((lat + nudge) * 1e6) / 1e6, longitude: Math.round((lng - nudge * 0.8) * 1e6) / 1e6 };
    visit.arrived_at = bogotaStamp(planned.arrive, 0, day);
    visit.departed_at = bogotaStamp(addMinutes(planned.arrive, planned.minutes), 0, day);
    visit.checkin_method = 'gps';
    visit.location = { ...point, accuracy_meters: 6 + ((planned.store + planned.minutes) % 9) };
    visitPoints.push({ visitId: visit.id, storeId: store.id, ...point });
  });
  const first = plan[0];
  const last = plan[plan.length - 1];
  workday.shift.opened_at = bogotaStamp(addMinutes(first.arrive, -12), 0, day);
  workday.shift.closed_at = bogotaStamp(addMinutes(last.arrive, last.minutes + 8), 0, day);
  return { workday, visitPoints };
}

// ---------- Resultados esperados ----------

export interface MemberTotals {
  workerId: string;
  name: string;
  visits: number;
  invoiced: number;
  sales: number;
  units: number;
  /** En centésimas. */
  total: number;
}

export interface ProductTotals {
  sku: Sku;
  barcode: string;
  name: string;
  stock: number;
  sold: number;
  balance: number;
  shortfall: number;
  /** Cantidad sugerida de «Pedido para reponer»: faltante + 20 % redondeado hacia arriba (stock mínimo 0). */
  suggested: number;
  revenue: number;
  bySeller: Record<string, number>;
}

export function equipoResults(workdays: WorkdayExport[]): { members: MemberTotals[]; products: ProductTotals[] } {
  const members = workdays.map((workday): MemberTotals => {
    const completed = workday.sales.filter(sale => sale.status === 'completed');
    return {
      workerId: workday.worker.id, name: workday.worker.name,
      visits: workday.visits.length,
      invoiced: workday.visits.filter(visit => visit.outcome === 'invoiced').length,
      sales: completed.length,
      units: completed.reduce((sum, sale) => sum + sale.items.reduce((n, item) => n + item.quantity, 0), 0),
      total: completed.reduce((sum, sale) => sum + sale.total, 0),
    };
  });
  const products = DEMO_PRODUCTS.map((product): ProductTotals => {
    const barcode = barcodeOf(product.sku);
    const bySeller: Record<string, number> = {};
    let sold = 0;
    let revenue = 0;
    for (const workday of workdays) {
      for (const sale of workday.sales.filter(item => item.status === 'completed')) {
        for (const line of sale.items.filter(item => item.barcode === barcode)) {
          bySeller[workday.worker.id] = (bySeller[workday.worker.id] ?? 0) + line.quantity;
          sold += line.quantity;
          revenue += line.subtotal;
        }
      }
    }
    const shortfall = Math.max(0, sold - product.stock);
    return {
      sku: product.sku, barcode, name: product.name, stock: product.stock, sold,
      balance: product.stock - sold, shortfall,
      suggested: shortfall > 0 ? Math.ceil(shortfall * 1.2) : 0,
      revenue, bySeller,
    };
  });
  return { members, products };
}
