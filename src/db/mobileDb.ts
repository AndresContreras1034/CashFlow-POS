/**
 * Base de datos SQLite del celular.
 *
 * Cada operación escribe con una sola sentencia, así que no hace falta abrir
 * transacciones (el plugin SQL de Tauri no garantiza la misma conexión entre
 * llamadas). El stock y lo "ya enviado" se calculan, no se guardan aparte.
 *
 * `customers` y `visits` usan los mismos nombres de columna que la base del
 * administrador, para que la información viaje sin traducciones.
 */
import type { CreateSaleDto, SaleDetail, VoidSaleDto } from '../types';
import type { WorkdayExport, WorkerProfile } from '../types/workforce';
import type { RouteStore } from '../utils/routeStores';
import { buildMobileWorkdays, parseInventorySnapshot } from '../utils/mobileWorkday';
import type { WorkerStoreReport } from '../utils/workerStoreReports';

/** Coincide con `Database` de `@tauri-apps/plugin-sql`. */
export interface SqlDb {
  execute(query: string, values?: unknown[]): Promise<unknown>;
  select<T>(query: string, values?: unknown[]): Promise<T>;
}

export interface MobileProduct {
  id: number;
  barcode: string;
  name: string;
  price: number;
  stock: number;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS products (
     id INTEGER PRIMARY KEY,
     barcode TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL,
     price INTEGER NOT NULL CHECK (price >= 0)
   )`,
  `CREATE TABLE IF NOT EXISTS sales (
     id INTEGER PRIMARY KEY,
     idempotency_key TEXT UNIQUE,
     data TEXT NOT NULL
   )`,
  // Inventarios recibidos del administrador; manda el más reciente.
  `CREATE TABLE IF NOT EXISTS snapshots (
     id INTEGER PRIMARY KEY,
     payload TEXT NOT NULL
   )`,
  // Cierres de jornada. `sent_sales` es {"idVenta": "idJornada"}.
  `CREATE TABLE IF NOT EXISTS exports (
     id INTEGER PRIMARY KEY,
     workdays TEXT NOT NULL,
     sent_sales TEXT NOT NULL,
     sent_reports TEXT NOT NULL
   )`,
  // Tiendas del vendedor. En el administrador son clientes.
  `CREATE TABLE IF NOT EXISTS customers (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL CHECK (length(trim(name)) > 0),
     document_type TEXT,
     document_number TEXT,
     phone TEXT,
     email TEXT,
     address TEXT,
     city TEXT,
     latitude REAL,
     longitude REAL,
     notes TEXT,
     is_active INTEGER NOT NULL DEFAULT 1,
     created_by TEXT NOT NULL,
     created_at TEXT NOT NULL
   )`,
  // Un informe por tienda y día; registrarlo de nuevo lo reemplaza.
  `CREATE TABLE IF NOT EXISTS visits (
     worker_id TEXT NOT NULL,
     customer_id TEXT NOT NULL REFERENCES customers(id),
     report_date TEXT NOT NULL,
     outcome TEXT NOT NULL
       CHECK (outcome IN ('invoiced', 'closed', 'no_sale', 'not_found', 'rescheduled')),
     no_sale_reason TEXT
       CHECK (no_sale_reason IN ('closed', 'has_stock', 'price', 'owner_absent', 'other')),
     sales_total INTEGER,
     notes TEXT NOT NULL DEFAULT '',
     submitted_at TEXT NOT NULL,
     PRIMARY KEY (worker_id, customer_id, report_date)
   )`,
];

/**
 * Existencias del último inventario menos las ventas que el administrador aún no incluye.
 * Cada parte se calcula una sola vez (CTE materializado) y luego se cruza por producto;
 * antes se recorría todo el JSON por cada producto.
 */
const PRODUCTS_WITH_STOCK = `
  WITH latest AS MATERIALIZED (
    SELECT payload FROM snapshots ORDER BY id DESC LIMIT 1
  ),
  snap AS MATERIALIZED (
    SELECT json_extract(j.value, '$.barcode') AS barcode,
           json_extract(j.value, '$.stock') AS stock,
           MIN(CAST(j.key AS INTEGER))
    FROM latest, json_each(latest.payload, '$.products') j
    GROUP BY 1
  ),
  applied AS MATERIALIZED (
    SELECT a.value AS shift_id FROM latest, json_each(latest.payload, '$.applied_shift_ids') a
  ),
  included AS MATERIALIZED (
    SELECT DISTINCT sent.key AS sale_id
    FROM exports e, json_each(e.sent_sales) sent
    JOIN applied ON applied.shift_id = sent.value
  ),
  pending AS MATERIALIZED (
    SELECT json_extract(i.value, '$.variant_id') AS variant_id,
           SUM(json_extract(i.value, '$.quantity')) AS quantity
    FROM sales s, json_each(s.data, '$.items') i
    WHERE json_extract(s.data, '$.status') = 'completed'
      AND CAST(s.id AS TEXT) NOT IN (SELECT sale_id FROM included)
    GROUP BY 1
  )
  SELECT p.id, p.barcode, p.name, p.price,
         COALESCE(snap.stock, 0) - COALESCE(pending.quantity, 0) AS stock
  FROM products p
  LEFT JOIN snap ON snap.barcode = p.barcode
  LEFT JOIN pending ON pending.variant_id = p.id
  ORDER BY p.name`;

export interface SalesPageQuery {
  status?: string | null;
  createdBy?: string | null;
  dateFrom?: string | null;
  dateTo?: string | null;
  saleId?: number | null;
  paymentMethod?: string | null;
  page: number;
  pageSize: number;
}

export interface SalesPage {
  sales: SaleDetail[];
  total: number;
  totalAmount: number;
}

export const reportKey = (report: WorkerStoreReport): string =>
  `${report.report_date}:${report.store_id}:${report.submitted_at}`;

export async function openMobileDb(db: SqlDb) {
  for (const statement of SCHEMA) await db.execute(statement);

  const listProducts = () => db.select<MobileProduct[]>(PRODUCTS_WITH_STOCK);

  const toSale = (row: { id: number; data: string }): SaleDetail => {
    const sale = JSON.parse(row.data) as SaleDetail;
    return {
      ...sale,
      id: row.id,
      items: sale.items.map(item => ({ ...item, sale_id: row.id })),
      payments: sale.payments.map(payment => ({ ...payment, sale_id: row.id })),
    };
  };

  async function listSales(): Promise<SaleDetail[]> {
    const rows = await db.select<{ id: number; data: string }[]>(
      'SELECT id, data FROM sales ORDER BY id DESC',
    );
    return rows.map(toSale);
  }

  /**
   * Una página de ventas filtrada en SQLite: solo se leen y convierten las filas de la página,
   * no todo el historial. La fecha se compara en hora de Colombia (UTC-5, sin horario de verano).
   */
  async function listSalesPage(query: SalesPageQuery): Promise<SalesPage> {
    const where: string[] = [];
    const args: unknown[] = [];
    const bind = (value: unknown) => '$' + args.push(value);
    const day = "date(json_extract(data, '$.created_at'), '-5 hours')";
    if (query.status) where.push(`json_extract(data, '$.status') = ${bind(query.status)}`);
    if (query.createdBy) where.push(`json_extract(data, '$.created_by') = ${bind(query.createdBy)}`);
    if (query.dateFrom) where.push(`${day} >= ${bind(query.dateFrom)}`);
    if (query.dateTo) where.push(`${day} <= ${bind(query.dateTo)}`);
    if (query.saleId != null) where.push(`id = ${bind(query.saleId)}`);
    if (query.paymentMethod) {
      where.push(`EXISTS (SELECT 1 FROM json_each(data, '$.payments') p WHERE json_extract(p.value, '$.method') = ${bind(query.paymentMethod)})`);
    }
    const condition = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const [totals] = await db.select<{ total: number; amount: number | null }[]>(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN json_extract(data, '$.status') = 'completed' THEN json_extract(data, '$.total') ELSE 0 END) AS amount
       FROM sales ${condition}`,
      args,
    );
    const rows = await db.select<{ id: number; data: string }[]>(
      `SELECT id, data FROM sales ${condition} ORDER BY id DESC LIMIT ${bind(query.pageSize)} OFFSET ${bind((query.page - 1) * query.pageSize)}`,
      args,
    );
    return { sales: rows.map(toSale), total: totals?.total ?? 0, totalAmount: totals?.amount ?? 0 };
  }

  async function getSale(id: number): Promise<SaleDetail> {
    const [row] = await db.select<{ id: number; data: string }[]>(
      'SELECT id, data FROM sales WHERE id = $1',
      [id],
    );
    if (!row) throw new Error(`No existe la venta ${id}.`);
    return toSale(row);
  }

  async function sentSaleIds(): Promise<Set<number>> {
    const rows = await db.select<{ key: string }[]>(
      'SELECT sent.key AS key FROM exports e, json_each(e.sent_sales) sent',
    );
    return new Set(rows.map(row => Number(row.key)));
  }

  async function createSale(dto: CreateSaleDto, storeId: string | null): Promise<SaleDetail> {
    const key = dto.idempotency_key?.trim() || null;
    const findByKey = async () => {
      if (!key) return null;
      const [row] = await db.select<{ id: number }[]>(
        'SELECT id FROM sales WHERE idempotency_key = $1', [key],
      );
      return row ? getSale(row.id) : null;
    };
    const existing = await findByKey();
    if (existing) return existing;
    if (dto.items.length === 0) throw new Error('La venta no tiene productos.');

    const products = await listProducts();
    const requested = new Map<number, number>();
    const lines = dto.items.map((item, index) => {
      const product = products.find(entry => entry.id === item.variant_id);
      if (!product) throw new Error(`El producto ${item.variant_id} no existe.`);
      if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
        throw new Error('La cantidad debe ser un entero mayor que cero.');
      }
      const quantity = (requested.get(product.id) ?? 0) + item.quantity;
      requested.set(product.id, quantity);
      if (quantity > product.stock) throw new Error(`Stock insuficiente para ${product.name}.`);
      const discount = item.discount ?? 0;
      const subtotal = product.price * item.quantity - discount;
      if (discount < 0 || subtotal < 0) throw new Error('El descuento no es válido.');
      return { product, id: index + 1, quantity: item.quantity, discount, subtotal };
    });

    const subtotal = lines.reduce((sum, line) => sum + line.product.price * line.quantity, 0);
    const discount = lines.reduce((sum, line) => sum + line.discount, 0) + (dto.discount ?? 0);
    const total = subtotal - discount;
    const payments = dto.payments ?? [];
    if (total < 0) throw new Error('El descuento no es válido.');
    // El administrador rechaza la jornada si los pagos no suman el total.
    if (payments.reduce((sum, payment) => sum + payment.amount, 0) !== total) {
      throw new Error('Los pagos no suman el total de la venta.');
    }
    const cashPaid = payments
      .filter(payment => payment.method === 'cash')
      .reduce((sum, payment) => sum + payment.amount, 0);

    const sale: Omit<SaleDetail, 'id'> = {
      store_id: storeId,
      customer_id: dto.customer_id ?? null,
      subtotal,
      tax: 0,
      discount,
      total,
      status: 'completed',
      notes: dto.notes ?? null,
      courtesy_reason: dto.courtesy_reason ?? null,
      cash_received: dto.cash_received ?? null,
      change_given: dto.cash_received == null ? null : Math.max(0, dto.cash_received - cashPaid),
      created_by: dto.created_by ?? '',
      created_at: new Date().toISOString(),
      voided_at: null,
      void_reason: null,
      voided_by: null,
      items: lines.map(line => ({
        id: line.id,
        sale_id: 0,
        variant_id: line.product.id,
        quantity: line.quantity,
        unit_price: line.product.price,
        unit_cost: 0,
        discount: line.discount,
        tax: 0,
        subtotal: line.subtotal,
      })),
      payments: payments.map((payment, index) => ({
        id: index + 1, sale_id: 0, method: payment.method, amount: payment.amount,
      })),
      item_names: lines.map(line => ({
        item_id: line.id, product_name: line.product.name, sku: null, attributes: {},
      })),
    };
    await db.execute(
      'INSERT INTO sales (idempotency_key, data) VALUES ($1, $2)',
      [key, JSON.stringify(sale)],
    );
    const [row] = await db.select<{ id: number }[]>('SELECT MAX(id) AS id FROM sales');
    return getSale(row.id);
  }

  async function voidSale(id: number, dto: VoidSaleDto): Promise<SaleDetail> {
    const sale = await getSale(id);
    if ((await sentSaleIds()).has(id)) {
      throw new Error('Esta venta ya se envió al administrador; pídele a él que la anule.');
    }
    if (sale.status !== 'completed') throw new Error('Solo se pueden anular ventas completadas.');
    if (!dto.reason.trim()) throw new Error('Indica el motivo de la anulación.');
    const voided: SaleDetail = {
      ...sale,
      status: dto.target_status,
      voided_at: new Date().toISOString(),
      void_reason: dto.reason.trim(),
      voided_by: dto.performed_by ?? null,
    };
    await db.execute('UPDATE sales SET data = $1 WHERE id = $2', [JSON.stringify(voided), id]);
    return voided;
  }

  async function listStores(): Promise<RouteStore[]> {
    const rows = await db.select<{
      id: string; name: string; address: string | null; city: string | null;
      latitude: number; longitude: number;
    }[]>(
      `SELECT id, name, address, city, latitude, longitude
       FROM customers WHERE is_active = 1 ORDER BY created_at, name`,
    );
    return rows.map(row => ({
      id: row.id,
      name: row.name,
      address: row.address ?? '',
      municipality: row.city ?? '',
      coordinates: [row.latitude, row.longitude],
    }));
  }

  async function saveStore(store: RouteStore, workerId: string, now: Date = new Date()): Promise<void> {
    await db.execute(
      `INSERT INTO customers (id, name, address, city, latitude, longitude, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, address = excluded.address,
         city = excluded.city, latitude = excluded.latitude, longitude = excluded.longitude`,
      [store.id, store.name, store.address, store.municipality,
        store.coordinates[0], store.coordinates[1], workerId, now.toISOString()],
    );
  }

  const listReports = (workerId: string) => db.select<WorkerStoreReport[]>(
    `SELECT worker_id, customer_id AS store_id, report_date, outcome, no_sale_reason,
            sales_total, notes, submitted_at
     FROM visits WHERE worker_id = $1 ORDER BY report_date, submitted_at`,
    [workerId],
  );

  async function saveReports(reports: WorkerStoreReport[]): Promise<void> {
    for (const report of reports) {
      await db.execute(
        `INSERT INTO visits (worker_id, customer_id, report_date, outcome, no_sale_reason,
                             sales_total, notes, submitted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (worker_id, customer_id, report_date) DO UPDATE SET
           outcome = excluded.outcome, no_sale_reason = excluded.no_sale_reason,
           sales_total = excluded.sales_total, notes = excluded.notes,
           submitted_at = excluded.submitted_at`,
        [report.worker_id, report.store_id, report.report_date, report.outcome,
          report.no_sale_reason, report.sales_total, report.notes, report.submitted_at],
      );
    }
  }

  /** Ventas e informes que todavía no se han enviado. */
  async function pendingWork(reports: WorkerStoreReport[]) {
    const sent = await sentSaleIds();
    const rows = await db.select<{ value: string }[]>(
      'SELECT r.value AS value FROM exports e, json_each(e.sent_reports) r',
    );
    const sentReports = new Set(rows.map(row => row.value));
    return {
      sales: (await listSales()).filter(sale => !sent.has(sale.id)),
      reports: reports.filter(report => !sentReports.has(reportKey(report))),
    };
  }

  async function lastExport(): Promise<WorkdayExport[]> {
    const [row] = await db.select<{ workdays: string }[]>(
      'SELECT workdays FROM exports ORDER BY id DESC LIMIT 1',
    );
    return row ? JSON.parse(row.workdays) as WorkdayExport[] : [];
  }

  /** Genera las jornadas pendientes. Quedan marcadas como enviadas al guardarse. */
  async function closeWorkday(
    worker: WorkerProfile,
    reports: WorkerStoreReport[],
    stores: RouteStore[],
    now: Date = new Date(),
  ): Promise<WorkdayExport[]> {
    const { sales, reports: unsentReports } = await pendingWork(reports);
    const barcodes = Object.fromEntries(
      (await listProducts()).map(product => [product.id, product.barcode]),
    );
    const workdays = buildMobileWorkdays({
      worker,
      sales: sales.map(sale => ({ sale, barcodes })),
      reports: unsentReports,
      stores,
      now,
    });
    if (workdays.length === 0) throw new Error('No hay ventas ni visitas nuevas para enviar.');

    const sentSales: Record<number, string> = {};
    for (const workday of workdays) {
      for (const sale of sales) {
        if (workday.sales.some(item => item.id === `sale-${workday.shift.id}-${sale.id}`)) {
          sentSales[sale.id] = workday.shift.id;
        }
      }
    }
    await db.execute(
      'INSERT INTO exports (workdays, sent_sales, sent_reports) VALUES ($1, $2, $3)',
      [JSON.stringify(workdays), JSON.stringify(sentSales), JSON.stringify(unsentReports.map(reportKey))],
    );
    return workdays;
  }

  /**
   * Aplica el inventario del administrador. Los productos nuevos solo se crean
   * si el archivo trae su precio.
   */
  async function applyInventory(
    raw: unknown,
  ): Promise<{ generatedOn: string; updated: number; withoutPrice: string[] }> {
    const snapshot = parseInventorySnapshot(raw);
    const known = new Set((await listProducts()).map(product => product.barcode));
    const withoutPrice: string[] = [];
    let updated = 0;
    for (const entry of snapshot.products) {
      const price = (entry as { price?: unknown }).price;
      const hasPrice = typeof price === 'number' && Number.isSafeInteger(price) && price >= 0;
      if (hasPrice) {
        await db.execute(
          `INSERT INTO products (barcode, name, price) VALUES ($1, $2, $3)
           ON CONFLICT (barcode) DO UPDATE SET name = excluded.name, price = excluded.price`,
          [entry.barcode, entry.name, price],
        );
      } else if (!known.has(entry.barcode)) {
        withoutPrice.push(entry.name);
        continue;
      }
      updated += 1;
    }
    await db.execute('INSERT INTO snapshots (payload) VALUES ($1)', [JSON.stringify(snapshot)]);
    return { generatedOn: snapshot.generated_on, updated, withoutPrice };
  }

  return {
    listProducts, listSales, listSalesPage, getSale, createSale, voidSale,
    pendingWork, lastExport, closeWorkday, applyInventory,
    listStores, saveStore, listReports, saveReports,
  };
}
