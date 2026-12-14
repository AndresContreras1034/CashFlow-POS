/**
 * Base de datos SQLite del celular.
 *
 * El plugin SQL de Tauri no garantiza la misma conexión entre llamadas, así
 * que no se usan transacciones (BEGIN/COMMIT). En su lugar:
 *   - cada escritura que importa es una sola sentencia (atómica por sí sola);
 *   - las escrituras pasan de una en una (`serial`), así dos toques rápidos
 *     no venden dos veces el mismo stock;
 *   - las operaciones de varias sentencias son idempotentes (repetirlas no daña).
 * El stock y lo "ya enviado" se calculan, no se guardan aparte.
 *
 * El esquema se versiona con `PRAGMA user_version` (ver MIGRATIONS).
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

/**
 * Migraciones del celular. La posición en la lista es la versión: la 1 es el
 * esquema original (con IF NOT EXISTS, así los celulares que ya lo tienen la
 * aceptan sin cambios). **Nunca edites una migración publicada: agrega otra.**
 */
const SCHEMA_V1 = [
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

/** 2: marcas internas (p. ej. una restauración que no terminó). */
const SCHEMA_V2 = [
  `CREATE TABLE IF NOT EXISTS meta (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   )`,
];

export const MIGRATIONS: readonly (readonly string[])[] = [SCHEMA_V1, SCHEMA_V2];

const RESTORE_MARKER = 'restore_in_progress';
export const RESTORE_INCOMPLETE_MESSAGE =
  'Una restauración del respaldo quedó a medias. Vuelve a restaurar el respaldo antes de seguir.';
const COLUMN_NAME = /^[a-z_]+$/;

/** Aplica las migraciones pendientes y deja `user_version` en la última. */
export async function migrate(db: SqlDb, migrations: readonly (readonly string[])[] = MIGRATIONS): Promise<number> {
  const [row] = await db.select<{ user_version: number }[]>('PRAGMA user_version');
  const current = row?.user_version ?? 0;
  if (current > migrations.length) {
    throw new Error(
      `Los datos de este celular son de una versión más nueva de la app (esquema ${current}). Actualiza la app antes de usarla.`,
    );
  }
  for (let version = current + 1; version <= migrations.length; version += 1) {
    for (const statement of migrations[version - 1]) await db.execute(statement);
    // PRAGMA no admite parámetros; `version` es un entero nuestro.
    await db.execute(`PRAGMA user_version = ${version}`);
  }
  return migrations.length;
}

/** Ejecuta las tareas de una en una, en orden de llegada. */
function serialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
}

/** Respaldo completo del celular: ventas pendientes incluidas. */
export interface MobileBackup {
  type: 'mobile_backup';
  /** Falta en los respaldos hechos antes de esta comprobación. */
  worker_id?: string;
  schema_version: number;
  generated_at: string;
  products: { id: number; barcode: string; name: string; price: number }[];
  sales: { id: number; idempotency_key: string | null; data: string }[];
  snapshots: { id: number; payload: string }[];
  exports: { id: number; workdays: string; sent_sales: string; sent_reports: string }[];
  customers: Record<string, unknown>[];
  visits: Record<string, unknown>[];
}

/** Orden de inserción: padres antes que hijos (visits referencia customers). */
const BACKUP_TABLES = ['products', 'sales', 'snapshots', 'exports', 'customers', 'visits'] as const;
type BackupTable = (typeof BACKUP_TABLES)[number];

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
  const schemaVersion = await migrate(db);
  const serial = serialQueue();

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

  const restoreInProgress = async () =>
    (await db.select<{ value: string }[]>('SELECT value FROM meta WHERE key = $1', [RESTORE_MARKER])).length > 0;

  /**
   * Escrituras del trabajo diario. Con una restauración a medias no se
   * permiten: repetir la restauración borra las tablas y se llevaría lo que
   * se hubiera hecho mientras tanto.
   */
  const writable = <T>(operation: () => Promise<T>) => serial(async () => {
    if (await restoreInProgress()) throw new Error(RESTORE_INCOMPLETE_MESSAGE);
    return operation();
  });

  const createSale = (dto: CreateSaleDto, storeId: string | null) =>
    writable(() => createSaleNow(dto, storeId));

  async function createSaleNow(dto: CreateSaleDto, storeId: string | null): Promise<SaleDetail> {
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
      // Con confirmación el stock queda en negativo y el PC lo registra así.
      if (quantity > product.stock && !dto.allow_oversell) {
        throw new Error(`Stock insuficiente para ${product.name}.`);
      }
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
    // RETURNING da el id de esta venta (antes MAX(id) podía dar el de otra).
    const [row] = await db.select<{ id: number }[]>(
      'INSERT INTO sales (idempotency_key, data) VALUES ($1, $2) RETURNING id',
      [key, JSON.stringify(sale)],
    );
    return getSale(row.id);
  }

  const voidSale = (id: number, dto: VoidSaleDto) => writable(() => voidSaleNow(id, dto));

  async function voidSaleNow(id: number, dto: VoidSaleDto): Promise<SaleDetail> {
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

  const saveStore = (store: RouteStore, workerId: string, now: Date = new Date()) =>
    writable(() => saveStoreNow(store, workerId, now));

  async function saveStoreNow(store: RouteStore, workerId: string, now: Date): Promise<void> {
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

  const saveReports = (reports: WorkerStoreReport[]) => writable(() => saveReportsNow(reports));

  async function saveReportsNow(reports: WorkerStoreReport[]): Promise<void> {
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
    // Se filtra en SQLite: traer todas las ventas para descartarlas tarda con un año de datos.
    const unsent = await db.select<{ id: number; data: string }[]>(
      `SELECT id, data FROM sales
       WHERE id NOT IN (SELECT CAST(sent.key AS INTEGER) FROM exports e, json_each(e.sent_sales) sent)
       ORDER BY id DESC`,
    );
    const rows = await db.select<{ value: string }[]>(
      'SELECT r.value AS value FROM exports e, json_each(e.sent_reports) r',
    );
    const sentReports = new Set(rows.map(row => row.value));
    return {
      sales: unsent.map(toSale),
      reports: reports.filter(report => !sentReports.has(reportKey(report))),
    };
  }

  async function lastExport(): Promise<WorkdayExport[]> {
    const [row] = await db.select<{ workdays: string }[]>(
      'SELECT workdays FROM exports ORDER BY id DESC LIMIT 1',
    );
    return row ? JSON.parse(row.workdays) as WorkdayExport[] : [];
  }

  async function latestSnapshotId(): Promise<string | undefined> {
    const [row] = await db.select<{ snapshot_id: string | null }[]>(
      "SELECT json_extract(payload, '$.snapshot_id') AS snapshot_id FROM snapshots ORDER BY id DESC LIMIT 1",
    );
    return row?.snapshot_id ?? undefined;
  }

  /**
   * Jornadas cerradas que el último inventario del PC todavía no incluye, para
   * volver a guardarlas si un archivo no llegó. Repetirlas no duplica ventas:
   * el PC reconoce cada jornada.
   */
  async function unconfirmedExports(): Promise<WorkdayExport[]> {
    const rows = await db.select<{ workday: string }[]>(
      `SELECT w.value AS workday FROM exports e, json_each(e.workdays) w
       WHERE json_extract(w.value, '$.shift.id') NOT IN (
         SELECT a.value
         FROM json_each((SELECT payload FROM snapshots ORDER BY id DESC LIMIT 1), '$.applied_shift_ids') a
       )
       ORDER BY e.id, w.key`,
    );
    return rows.map(row => JSON.parse(row.workday) as WorkdayExport);
  }

  /**
   * Jornadas ya cerradas, de la más reciente a la más antigua. Solo lee el
   * resumen de cada una; el archivo completo se pide con `getExport`. Ninguna
   * se borra.
   */
  async function listExports(query: { from?: string; page: number; pageSize: number }) {
    const rows = `FROM exports e, json_each(e.workdays) w
       WHERE substr(json_extract(w.value, '$.shift.opened_at'), 1, 10) >= $1`;
    const from = query.from ?? '';
    const [count] = await db.select<{ total: number }[]>(`SELECT COUNT(*) AS total ${rows}`, [from]);
    const items = await db.select<{
      export_id: string; date: string; closed_at: string; sales: number; amount: number; confirmed: number;
    }[]>(
      `SELECT json_extract(w.value, '$.export_id') AS export_id,
              substr(json_extract(w.value, '$.shift.opened_at'), 1, 10) AS date,
              json_extract(w.value, '$.shift.closed_at') AS closed_at,
              COALESCE(json_extract(w.value, '$.summary.sales_count'), 0) AS sales,
              COALESCE(json_extract(w.value, '$.summary.sales_total'), 0) AS amount,
              json_extract(w.value, '$.shift.id') IN (
                SELECT a.value
                FROM json_each((SELECT payload FROM snapshots ORDER BY id DESC LIMIT 1), '$.applied_shift_ids') a
              ) AS confirmed
       ${rows} ORDER BY e.id DESC, w.key DESC LIMIT $2 OFFSET $3`,
      [from, query.pageSize, (query.page - 1) * query.pageSize],
    );
    return {
      total: count?.total ?? 0,
      items: items.map(item => ({
        exportId: item.export_id,
        date: item.date,
        closedAt: item.closed_at,
        sales: item.sales,
        amount: item.amount,
        confirmed: Boolean(item.confirmed),
      })),
    };
  }

  /** Una jornada cerrada completa, para volver a enviarla. */
  async function getExport(exportId: string): Promise<WorkdayExport> {
    const [row] = await db.select<{ workday: string }[]>(
      `SELECT w.value AS workday FROM exports e, json_each(e.workdays) w
       WHERE json_extract(w.value, '$.export_id') = $1 LIMIT 1`,
      [exportId],
    );
    if (!row) throw new Error('No se encontró esa jornada en el celular.');
    return JSON.parse(row.workday) as WorkdayExport;
  }

  /**
   * ID del vendedor dueño de lo que todavía no está confirmado, si es distinto
   * de `workerId`. Cambiarlo dejaría esas ventas a nombre de otro.
   */
  async function workerIdConflict(workerId: string): Promise<string | null> {
    const unsent = await db.select<{ id: number }[]>(
      `SELECT id FROM sales
       WHERE id NOT IN (SELECT CAST(sent.key AS INTEGER) FROM exports e, json_each(e.sent_sales) sent)
       LIMIT 1`,
    );
    const unconfirmed = await unconfirmedExports();
    if (unsent.length === 0 && unconfirmed.length === 0) return null;
    const owners = await db.select<{ id: string }[]>(
      `SELECT value AS id FROM meta WHERE key = 'worker_id'
       UNION SELECT worker_id FROM visits
       UNION SELECT created_by FROM customers WHERE created_by IS NOT NULL`,
    );
    const known = [...unconfirmed.map(workday => workday.worker.id), ...owners.map(row => row.id)];
    return known.find(id => id !== workerId) ?? null;
  }

  const rememberWorkerId = (workerId: string) => writable(async () => {
    await db.execute(
      `INSERT INTO meta (key, value) VALUES ('worker_id', $1)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      [workerId],
    );
  });

  /** Genera las jornadas pendientes. Quedan marcadas como enviadas al guardarse. */
  const closeWorkday = (
    worker: WorkerProfile,
    reports: WorkerStoreReport[],
    stores: RouteStore[],
    now: Date = new Date(),
  ) => writable(() => closeWorkdayNow(worker, reports, stores, now));

  async function closeWorkdayNow(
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
      catalogSnapshotId: await latestSnapshotId(),
    });
    if (workdays.length === 0) throw new Error('No hay ventas ni visitas nuevas para enviar.');

    const sentSales: Record<number, string> = {};
    // El id de cada venta exportada es `sale-<jornada>-<id local>`: se recorre
    // una sola vez, sin cruzar todas las ventas con todas las jornadas.
    for (const workday of workdays) {
      const prefix = `sale-${workday.shift.id}-`;
      for (const item of workday.sales) {
        sentSales[Number(item.id.slice(prefix.length))] = workday.shift.id;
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
  const applyInventory = (raw: unknown) => writable(() => applyInventoryNow(raw));

  async function applyInventoryNow(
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

  /** Copia de todas las tablas, para guardarla fuera del celular. */
  const exportBackup = (now: Date = new Date(), workerId?: string) => serial(async (): Promise<MobileBackup> => {
    const all = <T>(table: string) => db.select<T[]>(`SELECT * FROM ${table} ORDER BY rowid`);
    return {
      type: 'mobile_backup',
      schema_version: schemaVersion,
      generated_at: now.toISOString(),
      // Sin informes ni jornadas, es lo único que dice de quién son las ventas.
      ...(workerId ? { worker_id: workerId } : {}),
      products: await all('products'),
      sales: await all('sales'),
      snapshots: await all('snapshots'),
      exports: await all('exports'),
      customers: await all('customers'),
      visits: await all('visits'),
    };
  });

  /**
   * Restaura un respaldo en un celular sin ventas (equipo nuevo o
   * reinstalado). Conserva los ids de las ventas: el administrador los usa
   * para no importar dos veces la misma venta.
   */
  /** true si una restauración se cortó a mitad: hay que volver a restaurar. */
  const isRestoreIncomplete = () => restoreInProgress();

  const restoreBackup = (raw: unknown, workerId?: string) => serial(async () => {
    const backup = parseMobileBackup(raw, schemaVersion);
    // Todo se valida antes de borrar nada, contra las tablas reales.
    await validateBackupRows(backup);
    // Las ventas sin enviar saldrían a nombre de quien usa este celular.
    const other = workerId && backupOwners(backup).find(id => id !== workerId);
    if (other) {
      throw new Error(
        `Este respaldo es del vendedor con ID "${other}" y este celular está configurado como "${workerId}". `
        + 'Borra los datos de la aplicación, configúrala con el ID del respaldo y restaura otra vez.',
      );
    }
    // Una restauración cortada se puede repetir; si no, no se pisa trabajo
    // del celular que aún no se ha enviado.
    if (!(await restoreInProgress())) {
      const pending: string[] = [];
      for (const [table, label] of [
        ['sales', 'ventas'], ['visits', 'visitas'], ['customers', 'tiendas'], ['exports', 'jornadas'],
      ] as const) {
        const [{ count }] = await db.select<{ count: number }[]>(`SELECT COUNT(*) AS count FROM ${table}`);
        if (count > 0) pending.push(label);
      }
      if (pending.length > 0) {
        throw new Error(
          `Este celular ya tiene ${pending.join(', ')}. Solo se restaura un respaldo en un celular nuevo o reinstalado.`,
        );
      }
    }

    await db.execute(
      'INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      [RESTORE_MARKER, new Date().toISOString()],
    );
    // Se vacía en orden inverso al de inserción (hijos primero).
    for (const table of [...BACKUP_TABLES].reverse()) {
      await db.execute(`DELETE FROM ${table}`);
    }
    for (const table of BACKUP_TABLES) {
      // De una en una, un año de ventas tardaba minuto y medio en el celular.
      for (const rows of insertBatches(backup[table] as Record<string, unknown>[])) {
        const columns = Object.keys(rows[0]);
        let next = 0;
        const groups = rows.map(() => `(${columns.map(() => `$${++next}`).join(', ')})`);
        await db.execute(
          `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${groups.join(', ')}`,
          rows.flatMap(row => columns.map(column => row[column])),
        );
      }
    }
    await db.execute('DELETE FROM meta WHERE key = $1', [RESTORE_MARKER]);
    return { sales: backup.sales.length, generatedAt: backup.generated_at };
  });

  /**
   * Cada fila debe poder insertarse: columnas que existen, obligatorias
   * presentes y referencias (visita → tienda) que estén en el respaldo.
   */
  async function validateBackupRows(backup: MobileBackup) {
    const damaged = (detail: string) => new Error(`El respaldo está dañado (${detail}).`);
    for (const table of BACKUP_TABLES) {
      const info = await db.select<{ name: string; type: string; notnull: number; dflt_value: unknown; pk: number }[]>(
        `PRAGMA table_info(${table})`,
      );
      const known = new Set(info.map(column => column.name));
      // Un único INTEGER PRIMARY KEY lo asigna SQLite si falta; el resto de
      // columnas NOT NULL sin valor por defecto debe venir en el respaldo.
      const keyColumns = info.filter(column => column.pk > 0);
      const autoId = keyColumns.length === 1 && keyColumns[0].type.toUpperCase() === 'INTEGER'
        ? keyColumns[0].name
        : null;
      const required = info
        .filter(column => column.name !== autoId)
        .filter(column => (column.notnull || column.pk > 0) && column.dflt_value === null)
        .map(column => column.name);
      const references = await db.select<{ table: string; from: string; to: string }[]>(
        `PRAGMA foreign_key_list(${table})`,
      );
      for (const row of backup[table] as Record<string, unknown>[]) {
        const columns = row && typeof row === 'object' ? Object.keys(row) : [];
        if (columns.length === 0) throw damaged(`fila vacía en ${table}`);
        const unknown = columns.find(column => !COLUMN_NAME.test(column) || !known.has(column));
        if (unknown) throw damaged(`columna ${unknown} en ${table}`);
        const missing = required.find(column => row[column] === null || row[column] === undefined);
        if (missing) throw damaged(`falta ${missing} en ${table}`);
        for (const reference of references) {
          const value = row[reference.from];
          if (value === null || value === undefined) continue;
          const parent = backup[reference.table as BackupTable] as Record<string, unknown>[] | undefined;
          if (!parent?.some(parentRow => parentRow[reference.to] === value)) {
            throw damaged(`${table}.${reference.from} = ${String(value)} no está en ${reference.table}`);
          }
        }
      }
    }
  }

  return {
    exportBackup, restoreBackup, isRestoreIncomplete,
    listProducts, listSales, listSalesPage, getSale, createSale, voidSale,
    pendingWork, lastExport, unconfirmedExports, listExports, getExport, workerIdConflict, rememberWorkerId, closeWorkday, applyInventory,
    listStores, saveStore, listReports, saveReports,
  };
}

const BATCH_ROWS = 200;
const BATCH_CHARS = 400_000;

/**
 * Filas seguidas con las mismas columnas, en grupos que caben en una sola
 * instrucción: hasta 200 filas o unos 400.000 caracteres.
 */
export function insertBatches(rows: Record<string, unknown>[]): Record<string, unknown>[][] {
  const batches: Record<string, unknown>[][] = [];
  let shape = '';
  let size = 0;
  for (const row of rows) {
    const columns = Object.keys(row).join();
    const chars = Object.values(row).reduce<number>((sum, value) => sum + String(value).length, 0);
    const batch = batches[batches.length - 1];
    if (batch && columns === shape && batch.length < BATCH_ROWS && size + chars <= BATCH_CHARS) {
      batch.push(row);
      size += chars;
    } else {
      batches.push([row]);
      shape = columns;
      size = chars;
    }
  }
  return batches;
}

/** IDs de vendedor que aparecen en un respaldo ya validado. */
function backupOwners(backup: MobileBackup): string[] {
  const rows = <T>(table: BackupTable) => backup[table] as T[];
  const exported = rows<{ workdays: string }>('exports').flatMap(row => {
    try {
      return (JSON.parse(row.workdays) as WorkdayExport[]).map(workday => workday.worker.id);
    } catch {
      throw new Error('El respaldo está dañado (jornada ilegible).');
    }
  });
  return [
    backup.worker_id,
    ...exported,
    ...rows<{ worker_id: string }>('visits').map(row => row.worker_id),
    ...rows<{ created_by: string | null }>('customers').map(row => row.created_by),
  ].filter((id): id is string => Boolean(id));
}

/** Valida la forma del respaldo antes de tocar la base. */
export function parseMobileBackup(raw: unknown, currentSchema: number = MIGRATIONS.length): MobileBackup {
  const value = raw as Partial<MobileBackup> | null;
  if (!value || typeof value !== 'object' || value.type !== 'mobile_backup') {
    throw new Error('El archivo no es un respaldo del celular de CashFlow.');
  }
  if (typeof value.schema_version !== 'number' || value.schema_version > currentSchema) {
    throw new Error('El respaldo es de una versión más nueva de la app. Actualiza la app primero.');
  }
  for (const table of BACKUP_TABLES) {
    if (!Array.isArray(value[table])) throw new Error(`El respaldo está incompleto: falta ${table}.`);
  }
  return value as MobileBackup;
}
