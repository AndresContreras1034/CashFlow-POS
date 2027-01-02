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
import { netPerLine } from '../utils/returnNet';
import { loadPeers, peerSoldMilli, type Advance, type AdvanceSale } from '../utils/advances';
import { QTY_MAX_MILLI, QTY_SCALE, lineAmountChecked } from '../utils/quantity';
import { PC_NO_FRACTIONS, qtyErrorMessage } from '../utils/qtyMessages';
import { MONEY_DEFAULTS } from '../utils/format';
import { newIdempotencyKey } from '../utils/debts';
import type { BackupHeader, BackupRow, BackupSource } from '../utils/backupFile';
import type { CreateSaleDto, SaleDetail, VoidSaleDto } from '../types';
import type { SaleEditDecision, SaleEditRecord, WorkdayExport, WorkerProfile } from '../types/workforce';
import type { RouteStore } from '../utils/routeStores';
import { creditDueError } from '../utils/credits';
import { bogotaDate, buildMobileWorkdays, parseInventorySnapshot, type SnapshotStore } from '../utils/mobileWorkday';
import {
  INLINE_EDIT, MAX_EDITS_PER_WORKDAY, blockedReason, buildEditedSale, exportBody, exportCredit, snapshotOf,
  type EditSaleInput,
} from '../utils/saleEdit';
import type { VisitTiming } from '../utils/visitLog';
import type { WorkerStoreReport } from '../utils/workerStoreReports';
import type { ReturnReportRecord, SaleOption } from '../utils/returnReports';
import type { ReturnValidation } from '../utils/returnValidations';
import { MAX_ITEMS } from '../utils/returnReports';
import type { Agenda } from '../utils/agenda';
import {
  NO_EDIT_SENT_NOTICE, NO_FIADO_NOTICE, parseStoredCapabilities, type PcCapabilities, type StoredCapabilities,
} from '../utils/pcCapabilities';
import type { DeliveryPartialItem, DeliveryResultRecord } from '../utils/deliveryResults';
import { createCreditsApi, storeAliases } from './creditsDb';
import { formatMoney } from '../utils/format';
import { OlderInventoryError, snapshotBaseOf } from '../utils/inventoryBase';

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
  /** Unidades enteras disponibles: `floor(stock_milli / 1000)` (también con faltante: −0,5 → −1). */
  stock: number;
  /** Stock exacto en milésimas (1 unidad = 1000). En un producto entero siempre es `stock × 1000`. */
  stock_milli: number;
  /** El último inventario del PC marcó la variante como «Caja» (admite fracciones). Presentaciones: nunca. */
  fractional: boolean;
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

const SHIFT_COLUMNS = `w.key,
  COALESCE(json_extract(w.value, '$.shift.id'), ''),
  COALESCE(json_extract(w.value, '$.export_id'), ''),
  COALESCE(substr(json_extract(w.value, '$.shift.opened_at'), 1, 10), ''),
  COALESCE(json_extract(w.value, '$.shift.closed_at'), ''),
  COALESCE(json_extract(w.value, '$.summary.sales_count'), 0),
  COALESCE(json_extract(w.value, '$.summary.sales_total'), 0)`;

/**
 * 3: con varios años, casi cada pantalla leía la base entera. Se agrega un
 * índice de ventas por día y un resumen de las jornadas enviadas, que los
 * disparadores mantienen al cerrar y al restaurar. Los datos siguen en
 * `exports`; el resumen se puede rehacer a partir de él y no va en el respaldo.
 */
const SCHEMA_V3 = [
  `CREATE INDEX IF NOT EXISTS sales_day ON sales (
     date(json_extract(data, '$.created_at'), '-5 hours'),
     json_extract(data, '$.status'),
     json_extract(data, '$.total')
   )`,
  `CREATE TABLE IF NOT EXISTS sent_sales (
     sale_id INTEGER PRIMARY KEY,
     shift_id TEXT NOT NULL,
     export_row INTEGER NOT NULL
   )`,
  'CREATE INDEX IF NOT EXISTS sent_sales_shift ON sent_sales (shift_id)',
  'CREATE INDEX IF NOT EXISTS sent_sales_export ON sent_sales (export_row)',
  `CREATE TABLE IF NOT EXISTS sent_reports (
     key TEXT NOT NULL,
     export_row INTEGER NOT NULL,
     PRIMARY KEY (key, export_row)
   )`,
  'CREATE INDEX IF NOT EXISTS sent_reports_export ON sent_reports (export_row)',
  `CREATE TABLE IF NOT EXISTS shifts (
     export_row INTEGER NOT NULL,
     position INTEGER NOT NULL,
     shift_id TEXT NOT NULL,
     export_id TEXT NOT NULL,
     opened_on TEXT NOT NULL,
     closed_at TEXT NOT NULL,
     sales INTEGER NOT NULL,
     amount INTEGER NOT NULL,
     PRIMARY KEY (export_row, position)
   )`,
  'CREATE INDEX IF NOT EXISTS shifts_export_id ON shifts (export_id)',
  'CREATE INDEX IF NOT EXISTS shifts_opened ON shifts (opened_on)',
  `CREATE TRIGGER IF NOT EXISTS exports_summary AFTER INSERT ON exports BEGIN
     INSERT OR REPLACE INTO sent_sales
       SELECT CAST(key AS INTEGER), value, NEW.id FROM json_each(NEW.sent_sales);
     INSERT OR IGNORE INTO sent_reports SELECT value, NEW.id FROM json_each(NEW.sent_reports);
     INSERT OR REPLACE INTO shifts SELECT NEW.id, ${SHIFT_COLUMNS} FROM json_each(NEW.workdays) w;
   END`,
  `CREATE TRIGGER IF NOT EXISTS exports_summary_removed AFTER DELETE ON exports BEGIN
     DELETE FROM sent_sales WHERE export_row = OLD.id;
     DELETE FROM sent_reports WHERE export_row = OLD.id;
     DELETE FROM shifts WHERE export_row = OLD.id;
   END`,
  `INSERT OR REPLACE INTO sent_sales
     SELECT CAST(j.key AS INTEGER), j.value, e.id FROM exports e, json_each(e.sent_sales) j`,
  `INSERT OR IGNORE INTO sent_reports
     SELECT j.value, e.id FROM exports e, json_each(e.sent_reports) j`,
  `INSERT OR REPLACE INTO shifts
     SELECT e.id, ${SHIFT_COLUMNS} FROM exports e, json_each(e.workdays) w`,
];

/**
 * 4: informes de devolución del vendedor. Solo agrega una tabla; no toca ningún
 * dato existente. `sent_export_id` queda en NULL hasta que una jornada exportada
 * lo lleva: mientras tanto se puede editar o eliminar.
 */
const SCHEMA_V4 = [
  `CREATE TABLE IF NOT EXISTS return_reports (
     id TEXT PRIMARY KEY,
     worker_id TEXT NOT NULL,
     created_at TEXT NOT NULL,
     report_date TEXT NOT NULL,
     store_id TEXT,
     store_name TEXT NOT NULL,
     reason TEXT NOT NULL,
     note TEXT,
     items TEXT NOT NULL,
     sent_export_id TEXT
   )`,
  'CREATE INDEX IF NOT EXISTS return_reports_date ON return_reports (report_date)',
  'CREATE INDEX IF NOT EXISTS return_reports_pending ON return_reports (sent_export_id)',
];

/**
 * 5: agenda semanal del trabajador y resultados de entrega. Solo agrega tablas.
 * `agenda` guarda el último `agenda.json` válido (una fila por trabajador); `first_day` es el día
 * en que este celular recibió agenda por primera vez (nada anterior se reclama como atrasado).
 * `delivery_results.sent_export_id` queda NULL hasta que una jornada lo lleva (hasta entonces se edita).
 */
const SCHEMA_V5 = [
  `CREATE TABLE IF NOT EXISTS agenda (
     worker_id TEXT PRIMARY KEY,
     role TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     data TEXT NOT NULL,
     first_day TEXT NOT NULL,
     fetched_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS agenda_task_done (
     entry_id TEXT NOT NULL,
     day TEXT NOT NULL,
     PRIMARY KEY (entry_id, day)
   )`,
  `CREATE TABLE IF NOT EXISTS delivery_results (
     id TEXT PRIMARY KEY,
     worker_id TEXT NOT NULL,
     sale_id TEXT NOT NULL,
     entry_day TEXT NOT NULL,
     status TEXT NOT NULL,
     reason TEXT,
     note TEXT,
     at TEXT NOT NULL,
     collected INTEGER,
     sent_export_id TEXT
   )`,
  'CREATE INDEX IF NOT EXISTS delivery_results_sale ON delivery_results (sale_id)',
  'CREATE INDEX IF NOT EXISTS delivery_results_pending ON delivery_results (sent_export_id)',
];

/**
 * 6: devoluciones atribuidas a una venta, validación del PC y ediciones de ventas. Solo agrega
 * columnas (con valor por defecto o NULL) y una tabla: ningún dato de V5 cambia y los respaldos de V5
 * se restauran igual. `sale_edits.sent_export_id` queda NULL hasta que una jornada lleva la edición.
 * Diseño: DISENO-DEVOLUCIONES-EDICION-COBRO §6.3.
 */
const SCHEMA_V6 = [
  "ALTER TABLE return_reports ADD COLUMN kind TEXT NOT NULL DEFAULT 'return'",
  'ALTER TABLE return_reports ADD COLUMN sale_local_id INTEGER',
  'ALTER TABLE return_reports ADD COLUMN sale_invoice TEXT',
  'ALTER TABLE return_reports ADD COLUMN sale_created_at TEXT',
  'ALTER TABLE return_reports ADD COLUMN sale_total INTEGER',
  // Lo que decide el PC (returnValidations).
  'ALTER TABLE return_reports ADD COLUMN validation_status TEXT',
  'ALTER TABLE return_reports ADD COLUMN accepted_qty INTEGER',
  'ALTER TABLE return_reports ADD COLUMN validation_note TEXT',
  'ALTER TABLE return_reports ADD COLUMN validated_at TEXT',
  'ALTER TABLE return_reports ADD COLUMN link TEXT',
  'CREATE INDEX IF NOT EXISTS return_reports_sale ON return_reports (sale_local_id)',
  `CREATE TABLE IF NOT EXISTS sale_edits (
     id TEXT PRIMARY KEY,
     sale_id INTEGER NOT NULL,
     worker_id TEXT NOT NULL,
     revision INTEGER NOT NULL,
     edited_at TEXT NOT NULL,
     reason TEXT NOT NULL,
     note TEXT,
     previous TEXT NOT NULL,
     current TEXT NOT NULL,
     stock_delta TEXT NOT NULL,
     sent_export_id TEXT,
     decision TEXT,
     decision_note TEXT,
     decided_at TEXT
   )`,
  'CREATE INDEX IF NOT EXISTS sale_edits_sale ON sale_edits (sale_id)',
  'CREATE INDEX IF NOT EXISTS sale_edits_pending ON sale_edits (sent_export_id)',
];

/** Las filas planas tal como las hacía el esquema 7 (sin `fractional` ni `stock_milli`). La V7 publicada no cambia. */
const snapshotRowsSqlV7 = (payload: string) => `
  SELECT barcode, stock, base_barcode, units FROM (
    SELECT json_extract(j.value, '$.barcode') AS barcode,
           json_extract(j.value, '$.stock') AS stock,
           CASE WHEN typeof(json_extract(j.value, '$.units')) = 'integer'
                 AND json_extract(j.value, '$.units') BETWEEN 2 AND 100000
                 AND typeof(json_extract(j.value, '$.base_barcode')) = 'text'
                 AND json_extract(j.value, '$.base_barcode') <> ''
                 AND json_extract(j.value, '$.base_barcode') <> json_extract(j.value, '$.barcode')
                THEN json_extract(j.value, '$.base_barcode') END AS base_barcode,
           json_extract(j.value, '$.units') AS units,
           MIN(CAST(j.key AS INTEGER)) AS position
    FROM json_each(${payload}, '$.products') j
    WHERE json_extract(j.value, '$.barcode') IS NOT NULL
    GROUP BY 1)`;
const REBUILD_SNAPSHOT_PRODUCTS_V7 = [
  'DELETE FROM snapshot_products',
  `INSERT OR IGNORE INTO snapshot_products (barcode, stock, base_barcode, units)
   ${snapshotRowsSqlV7('(SELECT payload FROM snapshots ORDER BY id DESC LIMIT 1)')}`,
];

/**
 * Filas planas del inventario (una por código de barras) a partir del JSON de un inventario.
 * Misma regla que usaba la consulta de stock: si un código se repite, vale la primera aparición;
 * de la presentación (caja…) solo vale el par `base_barcode`+`units` completo y válido.
 */
const snapshotRowsSql = (payload: string) => `
  SELECT barcode, stock, base_barcode, units,
         CASE WHEN raw_fractional = 1 AND typeof(raw_fractional) = 'integer' AND base_barcode IS NULL THEN 1 ELSE 0 END AS fractional,
         CASE WHEN raw_fractional = 1 AND typeof(raw_fractional) = 'integer' AND base_barcode IS NULL
                   AND typeof(raw_milli) = 'integer' AND typeof(stock) = 'integer'
                   AND abs(raw_milli - stock * 1000) <= 1000 THEN raw_milli
              ELSE stock * 1000 END AS stock_milli
  FROM (
    SELECT json_extract(j.value, '$.barcode') AS barcode,
           json_extract(j.value, '$.stock') AS stock,
           CASE WHEN typeof(json_extract(j.value, '$.units')) = 'integer'
                 AND json_extract(j.value, '$.units') BETWEEN 2 AND 100000
                 AND typeof(json_extract(j.value, '$.base_barcode')) = 'text'
                 AND json_extract(j.value, '$.base_barcode') <> ''
                 AND json_extract(j.value, '$.base_barcode') <> json_extract(j.value, '$.barcode')
                THEN json_extract(j.value, '$.base_barcode') END AS base_barcode,
           json_extract(j.value, '$.units') AS units,
           json_extract(j.value, '$.fractional') AS raw_fractional,
           json_extract(j.value, '$.stock_milli') AS raw_milli,
           MIN(CAST(j.key AS INTEGER)) AS position
    FROM json_each(${payload}, '$.products') j
    WHERE json_extract(j.value, '$.barcode') IS NOT NULL
    GROUP BY 1)`;
const SNAPSHOT_COLUMNS = 'barcode, stock, base_barcode, units, fractional, stock_milli';
/** Rehace `snapshot_products` desde el último inventario guardado (migración y restauración). */
const REBUILD_SNAPSHOT_PRODUCTS = [
  'DELETE FROM snapshot_products',
  `INSERT OR IGNORE INTO snapshot_products (${SNAPSHOT_COLUMNS})
   ${snapshotRowsSql('(SELECT payload FROM snapshots ORDER BY id DESC LIMIT 1)')}`,
];

/**
 * 7: `snapshot_products`, el último inventario aplanado (R-01). El stock se calculaba re-leyendo todo el
 * JSON del inventario en cada consulta (cuadrático con el catálogo). Es una tabla derivada de `snapshots`:
 * no entra en el respaldo (se rehace al restaurar) y un disparador la reconstruye en la MISMA sentencia
 * que guarda el inventario, así nunca queda a medias. Solo agrega; los datos existentes no cambian y se
 * rellena aquí con el inventario ya guardado (también si la migración se repite).
 */
const SCHEMA_V7 = [
  `CREATE TABLE IF NOT EXISTS snapshot_products (
     barcode TEXT PRIMARY KEY,
     stock,
     base_barcode TEXT,
     units
   )`,
  `CREATE TRIGGER IF NOT EXISTS snapshots_flatten AFTER INSERT ON snapshots BEGIN
     DELETE FROM snapshot_products;
     INSERT OR IGNORE INTO snapshot_products (barcode, stock, base_barcode, units)
     ${snapshotRowsSqlV7('NEW.payload')};
   END`,
  ...REBUILD_SNAPSHOT_PRODUCTS_V7,
];

/**
 * 8: abonos a fiados (`credit_payments`). Solo agrega una tabla y dos índices: ningún dato existente
 * cambia y los respaldos de V7 (sin esta tabla) se restauran igual, con la tabla vacía. El fiado en sí
 * sigue viviendo en la venta; aquí van sus abonos. `id` es el UUID que viaja al PC (idempotencia por
 * `(device_id, id)`); `local_id` es el número local. `sent_export_id` queda NULL hasta que una jornada
 * lleva el abono. Contrato: docs/CONTRATO-DEVOLUCIONES-FIADO.md §1.
 */
const SCHEMA_V8 = [
  `CREATE TABLE IF NOT EXISTS credit_payments (
     local_id INTEGER PRIMARY KEY AUTOINCREMENT,
     id TEXT NOT NULL UNIQUE,
     credit_id TEXT NOT NULL,
     sale_id INTEGER NOT NULL,
     worker_id TEXT NOT NULL,
     amount INTEGER NOT NULL CHECK (amount > 0),
     method TEXT NOT NULL DEFAULT 'cash',
     paid_at TEXT NOT NULL,
     note TEXT,
     created_at TEXT NOT NULL,
     sent_export_id TEXT
   )`,
  'CREATE INDEX IF NOT EXISTS credit_payments_credit ON credit_payments (credit_id)',
  'CREATE INDEX IF NOT EXISTS credit_payments_pending ON credit_payments (sent_export_id)',
];

/**
 * 9: con 50.000 ventas, filtrar el historial por vendedor o medio de pago leía y
 * abría el JSON de todas (≈2 s). Se agrega un índice por vendedor (con estado y
 * total, para contar y sumar sin tocar la tabla) y `sale_methods`, una tabla de
 * apoyo con los medios de pago de cada venta, mantenida por disparadores. Como
 * `sent_sales`, se puede rehacer desde `sales`: no va en el respaldo y los disparadores la rehacen al restaurar. Es
 * idempotente: si la migración se corta a medias, al reabrir se repite sin daño.
 * `method` no lleva tipo a propósito: sin afinidad, la comparación es la misma
 * que con `json_extract` y el resultado de las consultas no cambia.
 */
const SALE_METHODS_OF = (sale: string) => `SELECT DISTINCT json_extract(p.value, '$.method'), ${sale}.id
     FROM json_each(${sale}.data, '$.payments') p
     WHERE json_extract(p.value, '$.method') IS NOT NULL`;
const SCHEMA_V9 = [
  `CREATE INDEX IF NOT EXISTS sales_creator ON sales (
     json_extract(data, '$.created_by'),
     json_extract(data, '$.status'),
     json_extract(data, '$.total')
   )`,
  `CREATE TABLE IF NOT EXISTS sale_methods (
     method,
     sale_id INTEGER NOT NULL,
     PRIMARY KEY (method, sale_id)
   ) WITHOUT ROWID`,
  `CREATE TRIGGER IF NOT EXISTS sale_methods_insert AFTER INSERT ON sales BEGIN
     INSERT OR IGNORE INTO sale_methods ${SALE_METHODS_OF('NEW')};
   END`,
  `CREATE TRIGGER IF NOT EXISTS sale_methods_update AFTER UPDATE OF data ON sales BEGIN
     DELETE FROM sale_methods WHERE sale_id = OLD.id;
     INSERT OR IGNORE INTO sale_methods ${SALE_METHODS_OF('NEW')};
   END`,
  `CREATE TRIGGER IF NOT EXISTS sale_methods_delete AFTER DELETE ON sales BEGIN
     DELETE FROM sale_methods WHERE sale_id = OLD.id;
   END`,
  `INSERT OR IGNORE INTO sale_methods
     SELECT DISTINCT json_extract(p.value, '$.method'), s.id
     FROM sales s, json_each(s.data, '$.payments') p
     WHERE json_extract(p.value, '$.method') IS NOT NULL`,
];

/**
 * 10: lo que el PC agrega a `returnValidations` (M5): `origin:"import"` (el PC rechazó el informe al recibir la
 * jornada y no lo guardó), `moneyReturned` y la venta a la que quedó atribuido (`saleLocalId`). Solo agrega
 * columnas con NULL por defecto: ningún dato de V9 cambia y los respaldos de V9 se restauran igual.
 */
const SCHEMA_V10 = [
  'ALTER TABLE return_reports ADD COLUMN validation_origin TEXT',
  'ALTER TABLE return_reports ADD COLUMN money_returned INTEGER',
  'ALTER TABLE return_reports ADD COLUMN linked_sale_local_id INTEGER',
];

/**
 * 11: venta fraccionada (diseño U-05, paso F-5). Cantidades en milésimas enteras (1 unidad = 1000); nada de
 * flotantes. SOLO esquema y stock: las funciones de venta no cambian y la capacidad `fractionalSales` sigue en 0.
 *  - `snapshot_products` (tabla derivada, no va en el respaldo) gana `fractional` y `stock_milli`. Se rehace
 *    entera (DROP + CREATE + relleno desde el último inventario): así la migración es idempotente aunque se corte
 *    a medias. Un inventario de un PC viejo no trae esos campos: producto entero, `stock_milli = stock × 1000`.
 *  - `sale_edits.stock_delta_milli`: el Δ de stock de cada edición en milésimas. Las ediciones existentes se
 *    rellenan ×1000 (exacto); un disparador rellena las nuevas que no lo traigan. `stock_delta` (entero) no se toca.
 *  - Las ventas guardadas NO se reescriben: una línea sin `qty_milli` vale `quantity × 1000`.
 * `ALTER TABLE ADD COLUMN` repetido (migración cortada antes de subir `user_version`) lo tolera `migrate`.
 */
const SCHEMA_V11 = [
  'DROP TRIGGER IF EXISTS snapshots_flatten',
  'DROP TABLE IF EXISTS snapshot_products',
  `CREATE TABLE snapshot_products (
     barcode TEXT PRIMARY KEY,
     stock,
     base_barcode TEXT,
     units,
     fractional INTEGER NOT NULL DEFAULT 0,
     stock_milli INTEGER
   )`,
  `CREATE TRIGGER snapshots_flatten AFTER INSERT ON snapshots BEGIN
     DELETE FROM snapshot_products;
     INSERT OR IGNORE INTO snapshot_products (${SNAPSHOT_COLUMNS})
     ${snapshotRowsSql('NEW.payload')};
   END`,
  ...REBUILD_SNAPSHOT_PRODUCTS,
  'ALTER TABLE sale_edits ADD COLUMN stock_delta_milli TEXT',
  `UPDATE sale_edits SET stock_delta_milli =
     (SELECT json_group_object(key, value * 1000) FROM json_each(sale_edits.stock_delta))
   WHERE stock_delta_milli IS NULL`,
  'DROP TRIGGER IF EXISTS sale_edits_milli',
  `CREATE TRIGGER sale_edits_milli AFTER INSERT ON sale_edits WHEN NEW.stock_delta_milli IS NULL BEGIN
     UPDATE sale_edits SET stock_delta_milli =
       (SELECT json_group_object(key, value * 1000) FROM json_each(NEW.stock_delta))
     WHERE id = NEW.id;
   END`,
];

/**
 * 12: escala (3 años ≈ 52.000 ventas por celular, ver AUDITORIA-ESCALA-CELULAR). SOLO índices: ningún dato ni columna cambia y
 * los respaldos de V11 se restauran igual. `CREATE INDEX IF NOT EXISTS` es idempotente (una migración cortada se repite sin daño).
 *  - `sales_store`: tienda + estado + fecha + total. Sirve al filtro por tiendas del Historial (cuenta y suma sin abrir el JSON),
 *    a «devolución de una venta» (ventas de una tienda en 60 días) y a la deuda por tienda.
 *  - `sales_credit`: índice PARCIAL con solo las ventas con fiado (≈ 10 %): la lista de fiados dejó de leer todas las ventas.
 *    La consulta usa exactamente la misma expresión (`json_extract(data, '$.credit.amount') > 0`) para que SQLite lo elija.
 */
const SCHEMA_V12 = [
  `CREATE INDEX IF NOT EXISTS sales_store ON sales (
     json_extract(data, '$.store_id'),
     json_extract(data, '$.status'),
     json_extract(data, '$.created_at'),
     json_extract(data, '$.total')
   )`,
  `CREATE INDEX IF NOT EXISTS sales_credit ON sales (
     json_extract(data, '$.credit.amount')
   ) WHERE json_extract(data, '$.credit.amount') > 0`,
];

/**
 * 13: datos de contacto de la tienda (TIENDA-01). SOLO columnas nuevas y opcionales en `customers`: nombre del contacto, barrio o
 * punto de referencia y tipo de negocio. Ningún dato existente cambia y los respaldos anteriores se restauran igual
 * (`ALTER TABLE ADD COLUMN` repetido por una migración cortada lo tolera `migrate`). El teléfono ya existía (`phone`).
 */
const SCHEMA_V13 = [
  'ALTER TABLE customers ADD COLUMN contact_name TEXT',
  'ALTER TABLE customers ADD COLUMN neighborhood TEXT',
  'ALTER TABLE customers ADD COLUMN business_type TEXT',
];

/**
 * 14: entrega parcial (QOE-10). SOLO columnas nuevas y opcionales en `delivery_results`: `partial` (1 = parcial) y
 * `partial_items` (JSON `[{lineId, delivered, deliveredMilli?}]`). Las filas existentes quedan NULL = entrega completa,
 * tal como eran; nada se reescribe. `ALTER TABLE ADD COLUMN` repetido por una migración cortada lo tolera `migrate`.
 */
const SCHEMA_V14 = [
  'ALTER TABLE delivery_results ADD COLUMN partial INTEGER',
  'ALTER TABLE delivery_results ADD COLUMN partial_items TEXT',
];

/**
 * 15: identidad de la base del PC e importación atómica. Solo agrega tablas y un disparador: ningún dato existente cambia y
 * los respaldos de V14 se restauran igual (sin estas tablas).
 *  - `base_state`: `base_id`, `snapshot_seq` y `generated_at` del último inventario aplicado, y las bases retiradas.
 *  - `set_aside`: lo que era de una base anterior del PC. Nada se borra: solo deja de restar stock y de enviarse.
 *  - `inventory_inbox`: una sola sentencia (INSERT) dispara TODA la importación (productos, tiendas, apartado de la base
 *    anterior e inventario). Sin transacciones en el plugin, es la forma de que sea todo o nada. Queda siempre vacía.
 */
const setAsideOnSwitch = (kind: string, ref: string, from: string) =>
  `INSERT OR IGNORE INTO set_aside (kind, ref, base_id, at)
     SELECT '${kind}', ${ref}, json_extract(NEW.data, '$.switch_from'), json_extract(NEW.data, '$.now')
     FROM ${from} WHERE json_extract(NEW.data, '$.switch_from') IS NOT NULL;`;

const SCHEMA_V15 = [
  'CREATE TABLE IF NOT EXISTS base_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  `CREATE TABLE IF NOT EXISTS set_aside (
     kind TEXT NOT NULL,
     ref NOT NULL,
     base_id TEXT NOT NULL,
     at TEXT NOT NULL,
     PRIMARY KEY (kind, ref)
   )`,
  'CREATE TABLE IF NOT EXISTS inventory_inbox (id INTEGER PRIMARY KEY, data TEXT NOT NULL)',
  'DROP TRIGGER IF EXISTS inventory_inbox_apply',
  `CREATE TRIGGER inventory_inbox_apply AFTER INSERT ON inventory_inbox BEGIN
     ${setAsideOnSwitch('sale', 'id', 'sales')}
     ${setAsideOnSwitch('edit', 'id', 'sale_edits')}
     ${setAsideOnSwitch('return', 'id', 'return_reports')}
     ${setAsideOnSwitch('payment', 'id', 'credit_payments')}
     ${setAsideOnSwitch('delivery', 'id', 'delivery_results')}
     ${setAsideOnSwitch('visit', "report_date || ':' || customer_id || ':' || submitted_at", 'visits')}
     ${setAsideOnSwitch('shift', 'shift_id', 'shifts')}

     INSERT INTO products (barcode, name, price)
       SELECT json_extract(j.value, '$.barcode'), json_extract(j.value, '$.name'), json_extract(j.value, '$.price')
       FROM json_each(NEW.data, '$.priced') j WHERE true
       ON CONFLICT (barcode) DO UPDATE SET name = excluded.name, price = excluded.price;

     UPDATE customers SET is_active = 0
       WHERE json_type(NEW.data, '$.route') = 'array' AND id <> '' AND id NOT GLOB '*[^0-9]*';
     INSERT INTO customers (id, name, address, city, latitude, longitude, created_by, created_at, notes, phone)
       SELECT json_extract(r.value, '$.id'), json_extract(r.value, '$.name'), json_extract(r.value, '$.address'),
              json_extract(r.value, '$.city'), json_extract(r.value, '$.latitude'), json_extract(r.value, '$.longitude'),
              json_extract(NEW.data, '$.worker_id'), json_extract(NEW.data, '$.now'),
              json_extract(r.value, '$.notes'), json_extract(r.value, '$.phone')
       FROM json_each(NEW.data, '$.route') r WHERE json_type(r.value) = 'object'
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, address = excluded.address,
         city = excluded.city, latitude = excluded.latitude, longitude = excluded.longitude,
         notes = excluded.notes, phone = COALESCE(excluded.phone, customers.phone), is_active = 1;

     DELETE FROM base_state WHERE json_extract(NEW.data, '$.switch_from') IS NOT NULL AND key IN ('snapshot_seq', 'generated_at');
     DELETE FROM base_state WHERE key = 'retired:' || json_extract(NEW.data, '$.base_id');
     INSERT OR REPLACE INTO base_state (key, value)
       SELECT 'retired:' || json_extract(NEW.data, '$.switch_from'), json_extract(NEW.data, '$.retired')
       WHERE json_extract(NEW.data, '$.switch_from') IS NOT NULL;
     INSERT OR REPLACE INTO base_state (key, value)
       SELECT 'base_id', json_extract(NEW.data, '$.base_id') WHERE json_extract(NEW.data, '$.base_id') IS NOT NULL;
     INSERT OR REPLACE INTO base_state (key, value)
       SELECT 'snapshot_seq', json_extract(NEW.data, '$.seq') WHERE json_extract(NEW.data, '$.seq') IS NOT NULL;
     INSERT OR REPLACE INTO base_state (key, value)
       SELECT 'generated_at', json_extract(NEW.data, '$.generated_at') WHERE json_extract(NEW.data, '$.generated_at') IS NOT NULL;

     INSERT INTO snapshots (payload) VALUES (json_extract(NEW.data, '$.snapshot'));
     DELETE FROM snapshots WHERE id NOT IN (SELECT id FROM snapshots ORDER BY id DESC LIMIT 3);
     DELETE FROM inventory_inbox WHERE id = NEW.id;
   END`,
];

export const MIGRATIONS: readonly (readonly string[])[] = [
  SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4, SCHEMA_V5, SCHEMA_V6, SCHEMA_V7, SCHEMA_V8, SCHEMA_V9, SCHEMA_V10, SCHEMA_V11, SCHEMA_V12,
  SCHEMA_V13, SCHEMA_V14, SCHEMA_V15,
];

interface DeliveryRow {
  id: string; worker_id: string; sale_id: string; entry_day: string; status: string; reason: string | null;
  note: string | null; at: string; collected: number | null; sent_export_id: string | null;
  partial?: number | null; partial_items?: string | null;
}

/** Renglones de una entrega parcial guardados; JSON dañado o con formas raras = sin parcial (nunca lanza). */
function parsePartialItems(text: string | null | undefined): DeliveryPartialItem[] | undefined {
  if (!text) return undefined;
  try {
    const raw: unknown = JSON.parse(text);
    if (!Array.isArray(raw) || raw.length === 0) return undefined;
    const items: DeliveryPartialItem[] = [];
    for (const item of raw) {
      if (typeof item !== 'object' || item === null) return undefined;
      const { lineId, delivered, deliveredMilli } = item as Record<string, unknown>;
      if (typeof lineId !== 'string' || !Number.isSafeInteger(delivered) || (delivered as number) < 0) return undefined;
      if (deliveredMilli !== undefined && (!Number.isSafeInteger(deliveredMilli) || (deliveredMilli as number) < 0)) return undefined;
      items.push({ lineId, delivered: delivered as number, ...(deliveredMilli !== undefined ? { deliveredMilli: deliveredMilli as number } : {}) });
    }
    return items;
  } catch {
    return undefined;
  }
}

const toDeliveryResult = (row: DeliveryRow): DeliveryResultRecord => ({
  id: row.id,
  workerId: row.worker_id,
  saleId: row.sale_id,
  entryDay: row.entry_day,
  status: row.status as DeliveryResultRecord['status'],
  ...(row.reason ? { reason: row.reason as DeliveryResultRecord['reason'] } : {}),
  ...(row.note ? { note: row.note } : {}),
  at: row.at,
  ...(row.collected !== null ? { collected: row.collected } : {}),
  ...(row.partial === 1 && parsePartialItems(row.partial_items) ? { partial: true as const, items: parsePartialItems(row.partial_items) } : {}),
  sentExportId: row.sent_export_id,
});

interface ReturnRow {
  id: string; worker_id: string; created_at: string; report_date: string; store_id: string | null;
  store_name: string; reason: string; note: string | null; items: string; sent_export_id: string | null;
  kind?: string | null; sale_local_id?: number | null; sale_invoice?: string | null; sale_created_at?: string | null;
  sale_total?: number | null; validation_status?: string | null; accepted_qty?: number | null;
  validation_note?: string | null; validated_at?: string | null; link?: string | null;
  validation_origin?: string | null; money_returned?: number | null; linked_sale_local_id?: number | null;
}

const toReturnReport = (row: ReturnRow): ReturnReportRecord => ({
  id: row.id,
  workerId: row.worker_id,
  createdAt: row.created_at,
  reportDate: row.report_date,
  ...(row.store_id ? { storeId: row.store_id } : {}),
  storeName: row.store_name,
  reason: row.reason as ReturnReportRecord['reason'],
  ...(row.kind && row.kind !== 'return' ? { kind: row.kind as ReturnReportRecord['kind'] } : {}),
  ...(row.note ? { note: row.note } : {}),
  items: JSON.parse(row.items) as ReturnReportRecord['items'],
  ...(row.sale_local_id != null ? { saleLocalId: row.sale_local_id } : {}),
  ...(row.sale_invoice ? { saleInvoice: row.sale_invoice } : {}),
  ...(row.sale_created_at ? { saleCreatedAt: row.sale_created_at } : {}),
  ...(row.sale_total != null ? { saleTotal: row.sale_total } : {}),
  sentExportId: row.sent_export_id,
  ...(row.validation_status ? { validationStatus: row.validation_status as ReturnReportRecord['validationStatus'] } : {}),
  ...(row.accepted_qty != null ? { acceptedQty: row.accepted_qty } : {}),
  ...(row.validation_note ? { validationNote: row.validation_note } : {}),
  ...(row.validated_at ? { validatedAt: row.validated_at } : {}),
  ...(row.link ? { link: row.link as ReturnReportRecord['link'] } : {}),
  ...(row.validation_origin === 'import' ? { validationOrigin: 'import' as const } : {}),
  ...(row.money_returned ? { moneyReturned: true as const } : {}),
  ...(row.linked_sale_local_id != null ? { linkedSaleLocalId: row.linked_sale_local_id } : {}),
});

/** Referencias apartadas por cambio de base del PC (`set_aside`). */
const setAsideRefs = (kind: string) => `(SELECT ref FROM set_aside WHERE kind = '${kind}')`;
/** Ventas sin enviar (sin las de una base anterior del PC). Con el índice no hace falta leer las demás ventas. */
const UNSENT_IDS = `SELECT id FROM sales INDEXED BY sales_day
  WHERE id NOT IN (SELECT sale_id FROM sent_sales) AND id NOT IN ${setAsideRefs('sale')}`;
/**
 * H-09: id de jornada sin su sufijo de lote (`-p2`, `-p3`…). `col` es una columna o expresión SQL.
 */
const shiftBase = (col: string) => `(CASE WHEN ${col} GLOB '*-p[0-9]' THEN substr(${col}, 1, length(${col}) - 3)
  WHEN ${col} GLOB '*-p[0-9][0-9]' THEN substr(${col}, 1, length(${col}) - 4)
  WHEN ${col} GLOB '*-p[0-9][0-9][0-9]' THEN substr(${col}, 1, length(${col}) - 5) ELSE ${col} END)`;
/**
 * H-09: día (AAAA-MM-DD, Bogotá) en que se cerró y envió la jornada: el sello `AAAA MM DD hh mm ss` de 14 dígitos con que termina
 * su id (`shift-<vendedor>-<día>-<sello>[-pN]`). NULL si el id no tiene esa forma (no se da por aplicada).
 */
const SENT_DAY = (col: string) => `(CASE WHEN ${shiftBase(col)} GLOB '*-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
  THEN substr(${shiftBase(col)}, -14, 4) || '-' || substr(${shiftBase(col)}, -10, 2) || '-' || substr(${shiftBase(col)}, -8, 2) END)`;
/** `applied_before` del último inventario (AAAA-MM-DD) o NULL: el PC viejo no lo envía y uno mal formado se ignora. */
const APPLIED_BEFORE = `(SELECT CASE WHEN b GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' THEN b END
  FROM (SELECT json_extract(payload, '$.applied_before') AS b FROM snapshots ORDER BY id DESC LIMIT 1))`;
/**
 * H-09: jornadas nuestras anteriores a `applied_before`: el PC ya las aplicó aunque ya no las liste en `applied_shift_ids`
 * (solo publica los últimos 120 días). Sin `applied_before` no devuelve nada.
 */
export const OLD_APPLIED_SHIFTS = `SELECT s.shift_id AS shift_id FROM shifts s
  WHERE ${APPLIED_BEFORE} IS NOT NULL AND ${SENT_DAY('s.shift_id')} < ${APPLIED_BEFORE}`;
/** Jornadas que el último inventario del PC ya incluye (las de la ventana y las anteriores a `applied_before`). */
const APPLIED_SHIFTS = `SELECT a.value
  FROM json_each((SELECT payload FROM snapshots ORDER BY id DESC LIMIT 1), '$.applied_shift_ids') a
  UNION SELECT o.shift_id FROM (${OLD_APPLIED_SHIFTS}) o`;
/** El archivo de una jornada dentro de su fila de `exports`. */
const WORKDAY_JSON = `SELECT json_extract(e.workdays, '$[' || s.position || ']') AS workday
  FROM shifts s JOIN exports e ON e.id = s.export_row`;
/** La misma clave que `reportKey`, calculada en SQLite. */
const REPORT_KEY = "report_date || ':' || customer_id || ':' || submitted_at";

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
    for (const statement of migrations[version - 1]) {
      try {
        await db.execute(statement);
      } catch (error) {
        // Migración cortada antes de subir `user_version`: la columna ya existe, se sigue (idempotente).
        const repeatedColumn = /^\s*ALTER TABLE\s+\w+\s+ADD COLUMN/i.test(statement)
          && /duplicate column/i.test(String((error as { message?: unknown })?.message ?? error));
        if (!repeatedColumn) throw error;
      }
    }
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
  /** Esquema 6. Falta en los respaldos anteriores y en los de formato JSON viejo: se restaura vacío. */
  sale_edits?: Record<string, unknown>[];
  /** Esquema 8. Falta en los respaldos anteriores: se restaura vacío. */
  credit_payments?: Record<string, unknown>[];
  /** Esquema 15 (identidad de la base del PC). Faltan en los respaldos anteriores: se restauran vacías. */
  base_state?: Record<string, unknown>[];
  set_aside?: Record<string, unknown>[];
  /** Devoluciones, entregas y agenda. Faltan en los respaldos anteriores. */
  return_reports?: Record<string, unknown>[];
  delivery_results?: Record<string, unknown>[];
  agenda?: Record<string, unknown>[];
  agenda_task_done?: Record<string, unknown>[];
}

/** Orden de inserción: padres antes que hijos (visits referencia customers). */
const BACKUP_TABLES = ['products', 'sales', 'snapshots', 'exports', 'customers', 'visits', 'sale_edits', 'credit_payments', 'base_state', 'set_aside', 'return_reports', 'delivery_results', 'agenda', 'agenda_task_done'] as const;
/** Tablas que un respaldo anterior puede no traer (se restauran vacías). */
const OPTIONAL_BACKUP_TABLES: readonly string[] = ['sale_edits', 'credit_payments', 'base_state', 'set_aside', 'return_reports', 'delivery_results', 'agenda', 'agenda_task_done'];
type BackupTable = (typeof BACKUP_TABLES)[number];

/**
 * Existencias del último inventario menos las ventas que el administrador aún no incluye.
 * El inventario se lee de `snapshot_products` (aplanada, con índice; ver SCHEMA_V7) y el resto de partes
 * se calculan una sola vez (CTE materializado) y luego se cruzan por producto.
 */
export const PRODUCTS_WITH_STOCK = `
  WITH latest AS MATERIALIZED (
    SELECT payload FROM snapshots ORDER BY id DESC LIMIT 1
  ),
  partial AS MATERIALIZED (
    SELECT q.value AS shift_id FROM latest, json_each(latest.payload, '$.partial_shift_ids') q
  ),
  unapplied AS MATERIALIZED (
    SELECT u.value AS sale_key FROM latest, json_each(latest.payload, '$.unapplied_sale_ids') u
  ),
  applied AS MATERIALIZED (
    SELECT a.value AS shift_id FROM latest, json_each(latest.payload, '$.applied_shift_ids') a
    UNION
    ${OLD_APPLIED_SHIFTS}
  ),
  -- Lo que el inventario del PC aún no descuenta: sin enviar, o en una jornada sin aplicar.
  uncounted AS MATERIALIZED (
    ${UNSENT_IDS}
    UNION ALL
    SELECT sale_id FROM sent_sales WHERE shift_id NOT IN (SELECT shift_id FROM applied)
      AND shift_id NOT IN (SELECT shift_id FROM partial)
      AND sale_id NOT IN ${setAsideRefs('sale')}
    UNION ALL
    -- Jornada recibida, pero esta venta en concreto no se descontó.
    SELECT sale_id FROM sent_sales
    WHERE shift_id IN (SELECT shift_id FROM partial)
      AND 'sale-' || shift_id || '-' || sale_id IN (SELECT sale_key FROM unapplied)
      AND sale_id NOT IN ${setAsideRefs('sale')}
  ),
  -- Ediciones de ventas YA enviadas: el PC conoce la última aplicada (de una jornada que ya recibió);
  -- lo que cambió después (sin enviar, sin recibir, rechazada o en revisión) sigue restando como Δ.
  known AS MATERIALIZED (
    SELECT e.sale_id AS sale_id, MAX(e.revision) AS revision
    FROM sale_edits e
    WHERE e.sent_export_id IS NOT NULL AND e.sent_export_id <> '${INLINE_EDIT}'
      -- También vale una jornada recibida a medias: la decisión 'applied' ya dice que el PC la descontó.
      AND substr(e.sent_export_id, 5) IN (SELECT shift_id FROM applied UNION ALL SELECT shift_id FROM partial)
      -- Sin respuesta del PC (decision NULL) NO es «aplicada»: un PC que no entiende saleEdits confirma la
      -- jornada y descarta la edición; solo una decisión explícita 'applied' deja de restar el Δ (H-02).
      AND e.decision = 'applied'
    GROUP BY e.sale_id
  ),
  edit_adj AS MATERIALIZED (
    -- Todo en milésimas. \`stock_delta_milli\` nunca es NULL: V11 rellena las existentes y un disparador las nuevas.
    SELECT CAST(d.key AS INTEGER) AS variant_id, d.value AS quantity
    FROM sale_edits e, json_each(e.stock_delta_milli) d
    WHERE (e.sent_export_id IS NULL OR e.sent_export_id <> '${INLINE_EDIT}')
      AND e.sale_id NOT IN (SELECT id FROM uncounted)
      AND e.id NOT IN ${setAsideRefs('edit')}
      AND e.revision > COALESCE((SELECT k.revision FROM known k WHERE k.sale_id = e.sale_id), 0)
  ),
  pending AS MATERIALIZED (
    SELECT variant_id, SUM(quantity) AS quantity FROM (
      SELECT json_extract(i.value, '$.variant_id') AS variant_id,
             -- Línea sin \`qty_milli\` (todas las de hoy): quantity × 1000, exacto.
             COALESCE(json_extract(i.value, '$.qty_milli'), json_extract(i.value, '$.quantity') * 1000) AS quantity
      FROM sales s, json_each(s.data, '$.items') i
      WHERE s.id IN (SELECT id FROM uncounted)
        AND json_extract(s.data, '$.status') = 'completed'
      UNION ALL
      SELECT variant_id, quantity FROM edit_adj
    )
    GROUP BY 1
  ),
  sold AS MATERIALIZED (
    SELECT p.barcode AS barcode, pending.quantity AS quantity
    FROM pending JOIN products p ON p.id = pending.variant_id
  ),
  -- Presentaciones con base conocida en el inventario y que no son base de otra (sin cadenas ni ciclos).
  link AS MATERIALIZED (
    SELECT s.barcode AS barcode, s.base_barcode AS base, s.units AS units
    FROM snapshot_products s JOIN snapshot_products b ON b.barcode = s.base_barcode
    WHERE s.base_barcode IS NOT NULL AND b.base_barcode IS NULL
  ),
  -- Unidades base que las presentaciones vendidas ya gastaron de cada base.
  consumed AS MATERIALIZED (
    SELECT link.base AS barcode, SUM(sold.quantity * link.units) AS quantity -- milésimas de la base
    FROM link JOIN sold ON sold.barcode = link.barcode
    GROUP BY 1
  ),
  calc AS (
    SELECT p.id, p.barcode, p.name, p.price,
           CASE WHEN link.barcode IS NOT NULL
                THEN COALESCE(bs.stock_milli, 0) - COALESCE(sb.quantity, 0) - COALESCE(cb.quantity, 0)
                ELSE COALESCE(snap.stock_milli, 0) - COALESCE(pending.quantity, 0) - COALESCE(consumed.quantity, 0)
           END AS avail,
           COALESCE(link.units, 1) AS units,
           CASE WHEN link.barcode IS NULL THEN COALESCE(snap.fractional, 0) ELSE 0 END AS fractional,
           (snap.barcode IS NOT NULL OR NOT EXISTS (SELECT 1 FROM latest)) AS in_snapshot
    FROM products p
    LEFT JOIN snapshot_products snap ON snap.barcode = p.barcode
    LEFT JOIN pending ON pending.variant_id = p.id
    LEFT JOIN consumed ON consumed.barcode = p.barcode
    LEFT JOIN link ON link.barcode = p.barcode
    LEFT JOIN snapshot_products bs ON bs.barcode = link.base
    LEFT JOIN sold sb ON sb.barcode = link.base
    LEFT JOIN consumed cb ON cb.barcode = link.base
  )
  SELECT id, barcode, name, price,
         -- Unidades enteras (y cajas enteras de una presentación): división hacia abajo, también con faltante.
         CASE WHEN CAST(avail / (units * 1000) AS INTEGER) * (units * 1000) > avail
              THEN CAST(avail / (units * 1000) AS INTEGER) - 1 ELSE CAST(avail / (units * 1000) AS INTEGER) END AS stock,
         -- Stock exacto: el de la variante; una presentación solo muestra cajas enteras.
         CASE WHEN units = 1 THEN avail
              ELSE (CASE WHEN CAST(avail / (units * 1000) AS INTEGER) * (units * 1000) > avail
                         THEN CAST(avail / (units * 1000) AS INTEGER) - 1 ELSE CAST(avail / (units * 1000) AS INTEGER) END) * 1000
         END AS stock_milli,
         fractional,
         in_snapshot
  FROM calc
  ORDER BY name`;

export interface AppliedInventory {
  generatedOn: string;
  updated: number;
  received: number;
  withoutPrice: string[];
  /** Códigos de barras repetidos en el inventario (`código: nombre / nombre`). */
  duplicated: string[];
  /** El PC cambió de base: ventas sin enviar que se apartaron y jornadas que ya no se envían. */
  baseSwitch?: { unsentSales: number; exportIds: string[] };
}

export interface SalesPageQuery {
  status?: string | null;
  createdBy?: string | null;
  dateFrom?: string | null;
  dateTo?: string | null;
  saleId?: number | null;
  paymentMethod?: string | null;
  /** Solo ventas con informe de devolución o arrepentimiento. */
  withReturn?: boolean;
  /** Solo ventas de estas tiendas (vacío = ninguna). */
  storeIds?: readonly string[];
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

/** Ventas para el avance: las que el PC no ha descontado y las recientes ($1 = desde cuándo). */
export const ADVANCE_SALES = `
  WITH latest AS MATERIALIZED (SELECT payload FROM snapshots ORDER BY id DESC LIMIT 1),
  -- Escala: solo se abren las ventas que PUEDEN cumplir alguna condición de abajo (sin enviar, de los últimos días, o en una
  -- jornada que el PC no aplicó). Antes se leía el JSON de TODAS las ventas (≈ 450 ms con 52.000). La condición exacta se repite
  -- después, así que el resultado es el mismo.
  candidates AS MATERIALIZED (
    SELECT id FROM sales INDEXED BY sales_day WHERE id NOT IN (SELECT sale_id FROM sent_sales)
    UNION
    -- Un instante ≥ $1 cae en un día de Colombia ≥ al de $1 (el índice está por día de Colombia).
    SELECT id FROM sales INDEXED BY sales_day WHERE date(json_extract(data, '$.created_at'), '-5 hours') >= date($1, '-5 hours')
    UNION
    SELECT m.sale_id FROM sent_sales m
    WHERE m.shift_id NOT IN (
      SELECT a.value FROM latest, json_each(latest.payload, '$.applied_shift_ids') a
      UNION ALL ${OLD_APPLIED_SHIFTS}
      UNION ALL SELECT q.value FROM latest, json_each(latest.payload, '$.partial_shift_ids') q)
    UNION
    SELECT m.sale_id FROM sent_sales m
    WHERE 'sale-' || m.shift_id || '-' || m.sale_id IN (
      SELECT u.value FROM latest, json_each(latest.payload, '$.unapplied_sale_ids') u)
  )
  SELECT s.id, m.shift_id, s.data
  FROM sales s LEFT JOIN sent_sales m ON m.sale_id = s.id
  WHERE s.id IN (SELECT id FROM candidates) AND s.id NOT IN ${setAsideRefs('sale')}
    AND json_extract(s.data, '$.status') = 'completed' AND (
    m.shift_id IS NULL
    OR julianday(json_extract(s.data, '$.created_at')) >= julianday($1)
    OR m.shift_id NOT IN (
      SELECT a.value FROM latest, json_each(latest.payload, '$.applied_shift_ids') a
      UNION ALL ${OLD_APPLIED_SHIFTS}
      UNION ALL SELECT q.value FROM latest, json_each(latest.payload, '$.partial_shift_ids') q)
    OR 'sale-' || m.shift_id || '-' || s.id IN (
      SELECT u.value FROM latest, json_each(latest.payload, '$.unapplied_sale_ids') u))
  ORDER BY s.id`;
/** Quien vende pudo quedarse con un inventario viejo: se le siguen mandando estos días. */
const ADVANCE_DAYS = 14;

export async function openMobileDb(db: SqlDb, peers: () => Advance[] = loadPeers) {
  const schemaVersion = await migrate(db);
  const serial = serialQueue();

  /** Todos, también los que el PC ya no envía: hacen falta sus códigos al cerrar la jornada. */
  const allProducts = async (): Promise<(MobileProduct & { in_snapshot: number })[]> =>
    (await db.select<(Omit<MobileProduct, 'fractional'> & { fractional: number; in_snapshot: number })[]>(PRODUCTS_WITH_STOCK))
      .map(row => ({ ...row, fractional: row.fractional === 1 }));
  /** Los que se pueden vender: los del último inventario del PC. */
  const listProducts = async (): Promise<MobileProduct[]> => {
    const list = (await allProducts())
      .filter(product => product.in_snapshot)
      .map(({ in_snapshot: _, ...product }) => product);
    const others = peers();
    if (others.length === 0) return list;
    const [row] = await db.select<{ payload: string }[]>('SELECT payload FROM snapshots ORDER BY id DESC LIMIT 1');
    const snapshot = JSON.parse(row?.payload ?? '{}') as Record<string, string[] | undefined>;
    const sold = peerSoldMilli(others, {
      applied: new Set(snapshot.applied_shift_ids),
      partial: new Set(snapshot.partial_shift_ids),
      unapplied: new Set(snapshot.unapplied_sale_ids),
    });
    // Una caja vendida por otro gasta unidades del producto base, y unas unidades sueltas dejan menos cajas.
    const boxes = new Map((await listPresentations()).map(box => [box.barcode, box]));
    const fromBase = new Map<string, number>();
    for (const [barcode, milli] of sold) {
      const box = boxes.get(barcode);
      const base = box?.base_barcode ?? barcode;
      fromBase.set(base, (fromBase.get(base) ?? 0) + milli * (box?.units ?? 1));
    }
    const byBarcode = new Map(list.map(product => [product.barcode, product]));
    return list.map(product => {
      const box = boxes.get(product.barcode);
      if (box) {
        const taken = fromBase.get(box.base_barcode) ?? 0;
        const base = byBarcode.get(box.base_barcode);
        if (taken === 0 || !base) return product;
        const whole = Math.floor((base.stock_milli - taken) / (box.units * QTY_SCALE));
        const stock = Math.min(product.stock, whole);
        return { ...product, stock, stock_milli: stock * QTY_SCALE };
      }
      const takenMilli = fromBase.get(product.barcode) ?? 0;
      if (takenMilli === 0) return product;
      // Lo que otro celular ya vendió viaja en milésimas (una línea entera = unidades × 1000): se resta de ambas medidas.
      const stockMilli = product.stock_milli - takenMilli;
      return { ...product, stock: Math.floor(stockMilli / QTY_SCALE), stock_milli: stockMilli };
    });
  };

  /** Lo que este celular publica para que los demás lo resten. */
  async function advanceSales(now: Date = new Date()): Promise<AdvanceSale[]> {
    const since = new Date(now.getTime() - ADVANCE_DAYS * 86_400_000).toISOString();
    const rows = await db.select<{ id: number; shift_id: string | null; data: string }[]>(ADVANCE_SALES, [since]);
    const barcodes = new Map((rows.length === 0 ? []
      : await db.select<{ id: number; barcode: string }[]>('SELECT id, barcode FROM products')
    ).map(product => [product.id, product.barcode]));
    return rows.map(row => ({
      key: row.shift_id ? `sale-${row.shift_id}-${row.id}` : `local-${row.id}`,
      shift_id: row.shift_id,
      items: (JSON.parse(row.data) as SaleDetail).items.flatMap(item => {
        const barcode = barcodes.get(item.variant_id);
        // Línea fraccionaria: `quantity` = techo (informativo y conservador) y `quantity_milli` la cantidad exacta.
        return barcode ? [{ barcode, quantity: item.quantity, ...(item.qty_milli !== undefined ? { quantity_milli: item.qty_milli } : {}) }] : [];
      }),
    }));
  }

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
      where.push(`id IN (SELECT sale_id FROM sale_methods WHERE method = ${bind(query.paymentMethod)})`);
    }
    if (query.storeIds) where.push(`json_extract(data, '$.store_id') IN (SELECT value FROM json_each(${bind(JSON.stringify(query.storeIds))}))`);
    if (query.withReturn) where.push('EXISTS (SELECT 1 FROM return_reports r WHERE r.sale_local_id = sales.id)');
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

  /**
   * La venta de este celular que corresponde a una factura enviada (`<jornada>-<número>`). Null si la vendió otro
   * equipo o está anulada.
   */
  async function saleByInvoice(invoice: string): Promise<{ id: number; total: number } | null> {
    const match = /^(.+)-(\d+)$/.exec(invoice.trim());
    if (!match) return null;
    const [row] = await db.select<{ id: number; data: string }[]>(
      `SELECT v.id, v.data FROM sales v JOIN sent_sales s ON s.sale_id = v.id
        WHERE v.id = $1 AND upper(s.shift_id) = $2`,
      [Number(match[2]), `SHIFT-${match[1].toUpperCase()}`],
    );
    if (!row) return null;
    const sale = toSale(row);
    return sale.status === 'completed' ? { id: sale.id, total: sale.total } : null;
  }

  async function getSale(id: number): Promise<SaleDetail> {
    const [row] = await db.select<{ id: number; data: string }[]>(
      'SELECT id, data FROM sales WHERE id = $1',
      [id],
    );
    if (!row) throw new Error(`No existe la venta ${id}.`);
    return toSale(row);
  }

  const wasSent = async (id: number) =>
    (await db.select<{ sale_id: number }[]>('SELECT sale_id FROM sent_sales WHERE sale_id = $1', [id])).length > 0;

  const isSetAside = async (kind: string, ref: number | string) =>
    (await db.select<unknown[]>('SELECT 1 FROM set_aside WHERE kind = $1 AND ref = $2', [kind, ref])).length > 0;

  const baseState = async (): Promise<Map<string, string>> => new Map(
    (await db.select<{ key: string; value: string }[]>('SELECT key, value FROM base_state'))
      .map(row => [row.key, String(row.value)]),
  );

  /** Jornadas (`export_id`) de una base anterior del PC: ya no se envían ni se reenvían. */
  const setAsideExportIds = async (): Promise<string[]> => (await db.select<{ export_id: string }[]>(
    `SELECT export_id FROM shifts WHERE shift_id IN ${setAsideRefs('shift')}`,
  )).map(row => row.export_id);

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

  /** Decimales de la moneda del PC (último inventario, `currency_decimals` 0..2); sin él, los del propio celular. */
  async function pcDecimals(): Promise<number> {
    const [row] = await db.select<{ decimals: unknown }[]>(
      "SELECT json_extract(payload, '$.currency_decimals') AS decimals FROM snapshots ORDER BY id DESC LIMIT 1",
    );
    const value = row?.decimals;
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2 ? value : MONEY_DEFAULTS.decimals;
  }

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
    // Venta fraccionada: la capacidad y los decimales del PC solo se consultan si alguna línea trae `qty_milli`
    // (una venta entera sigue exactamente el mismo camino de siempre).
    const anyMilli = dto.items.some(item => item.qty_milli !== undefined);
    const fractionalOk = anyMilli && (await getCapabilities()).capabilities.fractionalSales;
    const decimals = anyMilli ? await pcDecimals() : 0;
    const requested = new Map<number, number>(); // milésimas por producto
    const lines = dto.items.map((item, index) => {
      const product = products.find(entry => entry.id === item.variant_id);
      if (!product) throw new Error(`El producto ${item.variant_id} no existe.`);
      if (item.qty_milli === undefined) {
        if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
          throw new Error('La cantidad debe ser un entero mayor que cero.');
        }
      } else if (!Number.isSafeInteger(item.qty_milli) || item.qty_milli <= 0 || item.qty_milli > QTY_MAX_MILLI) {
        throw new Error(qtyErrorMessage(item.qty_milli > QTY_MAX_MILLI ? 'fuera_de_rango' : 'cantidad_cero'));
      }
      const milli = item.qty_milli ?? item.quantity * QTY_SCALE;
      const fractional = milli % QTY_SCALE !== 0;
      // Dos candados: la capacidad del PC y la casilla «Caja» del inventario. Sin alguno, la fracción se rechaza.
      if (fractional && !fractionalOk) throw new Error(PC_NO_FRACTIONS);
      if (fractional && !product.fractional) throw new Error(qtyErrorMessage('solo_enteros'));
      const total = (requested.get(product.id) ?? 0) + milli;
      requested.set(product.id, total);
      // Con confirmación el stock queda en negativo y el PC lo registra así.
      if (total > product.stock_milli && !dto.allow_oversell) {
        throw new Error(`Stock insuficiente para ${product.name}.`);
      }
      const discount = item.discount ?? 0;
      let gross = product.price * (milli / QTY_SCALE);
      if (fractional) {
        const amount = lineAmountChecked(product.price, milli, decimals);
        if ('error' in amount) throw new Error(qtyErrorMessage(amount.error));
        gross = amount.amount;
      }
      const subtotal = gross - discount;
      if (discount < 0 || subtotal < 0) throw new Error('El descuento no es válido.');
      return {
        product, id: index + 1, discount, subtotal, gross,
        quantity: fractional ? Math.ceil(milli / QTY_SCALE) : milli / QTY_SCALE,
        ...(fractional ? { qty_milli: milli } : {}),
      };
    });

    const subtotal = lines.reduce((sum, line) => sum + line.gross, 0);
    const discount = lines.reduce((sum, line) => sum + line.discount, 0) + (dto.discount ?? 0);
    const total = subtotal - discount;
    const payments = dto.payments ?? [];
    if (total < 0) throw new Error('El descuento no es válido.');
    const creditAmount = dto.credit?.amount ?? 0;
    if (!Number.isSafeInteger(creditAmount) || creditAmount < 0) throw new Error('El fiado no es válido.');
    // El administrador rechaza la jornada si pagos + fiado no suman el total.
    if (payments.reduce((sum, payment) => sum + payment.amount, 0) + creditAmount !== total) {
      throw new Error('Los pagos no suman el total de la venta.');
    }
    // Un fiado sin cliente no se puede cobrar después.
    if (creditAmount > 0 && !storeId) throw new Error('Para fiar escoge el cliente (tienda).');
    // Un PC que no declara `fiados` rechazaría la jornada entera: no se registra fiado hacia él.
    if (creditAmount > 0 && !(await getCapabilities()).capabilities.fiados) throw new Error(NO_FIADO_NOTICE);
    const paidAmount = payments.reduce((sum, payment) => sum + payment.amount, 0);
    const paymentMode = dto.payment_mode ?? (creditAmount === 0 ? undefined : paidAmount === 0 ? 'credit' : 'mixed');
    const cashPaid = payments
      .filter(payment => payment.method === 'cash')
      .reduce((sum, payment) => sum + payment.amount, 0);
    const dueError = creditDueError(dto.credit?.due_date, bogotaDate(new Date()));
    if (creditAmount > 0 && dueError) throw new Error(dueError);
    const dueDate = dto.credit?.due_date?.trim() || null;
    const creditNote = dto.credit?.note?.trim() || null;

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
        ...(line.qty_milli !== undefined ? { qty_milli: line.qty_milli } : {}),
        unit_price: line.product.price,
        unit_cost: 0,
        discount: line.discount,
        tax: 0,
        subtotal: line.subtotal,
      })),
      payments: payments.map((payment, index) => ({
        id: index + 1, sale_id: 0, method: payment.method, amount: payment.amount,
        ...(payment.declared === false ? { declared: false } : {}),
      })),
      ...(paymentMode ? { payment_mode: paymentMode, paid_amount: paidAmount } : {}),
      ...(creditAmount > 0
        ? { credit: { id: newIdempotencyKey(), amount: creditAmount, due_date: dueDate, note: creditNote,
          ...(dto.credit?.on_delivery ? { on_delivery: true } : {}) } }
        : {}),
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

  // ---------- Ediciones de ventas ----------

  interface EditRow {
    id: string; sale_id: number; worker_id: string; revision: number; edited_at: string; reason: string;
    note: string | null; previous: string; current: string; stock_delta: string; sent_export_id: string | null;
    decision: string | null; decision_note: string | null; decided_at: string | null;
  }

  /** Una fila de `sale_edits`; `saleCreatedAt`/`saleTotal` se calculan con la venta tal como llegó al PC. */
  const toEditRecord = (row: EditRow, saleCreatedAt: string | undefined, saleTotal: number | undefined): SaleEditRecord => ({
    id: row.id,
    saleId: row.sale_id,
    workerId: row.worker_id,
    revision: row.revision,
    editedAt: row.edited_at,
    reason: row.reason as SaleEditRecord['reason'],
    ...(row.note ? { note: row.note } : {}),
    previous: JSON.parse(row.previous) as SaleEditRecord['previous'],
    current: JSON.parse(row.current) as SaleEditRecord['current'],
    stockDelta: JSON.parse(row.stock_delta) as Record<string, number>,
    ...(saleCreatedAt ? { saleCreatedAt } : {}),
    ...(saleTotal !== undefined ? { saleTotal } : {}),
    sentExportId: row.sent_export_id,
    ...(row.decision ? { decision: row.decision as SaleEditRecord['decision'] } : {}),
    ...(row.decision_note ? { decisionNote: row.decision_note } : {}),
    ...(row.decided_at ? { decidedAt: row.decided_at } : {}),
  });

  /**
   * Las filas con la fecha y el total de la venta como el PC la conoce: la fecha no cambia nunca y el
   * total es el de la primera edición posterior al envío (su `previous`), no el de la revisión 0 (la venta
   * pudo editarse antes de enviarse).
   */
  async function withSaleInfo(rows: EditRow[]): Promise<SaleEditRecord[]> {
    if (rows.length === 0) return [];
    const ids = [...new Set(rows.map(row => row.sale_id))];
    const sales = await db.select<{ id: number; created_at: string }[]>(
      `SELECT id, json_extract(data, '$.created_at') AS created_at FROM sales WHERE id IN (SELECT value FROM json_each($1))`,
      [JSON.stringify(ids)],
    );
    const createdAt = new Map(sales.map(sale => [sale.id, sale.created_at]));
    const firsts = await db.select<{ sale_id: number; previous: string }[]>(
      `SELECT e.sale_id, e.previous FROM sale_edits e
       WHERE e.sale_id IN (SELECT value FROM json_each($1)) AND e.sent_export_id IS NOT '${INLINE_EDIT}'
         AND e.revision = (SELECT MIN(f.revision) FROM sale_edits f
                           WHERE f.sale_id = e.sale_id AND f.sent_export_id IS NOT '${INLINE_EDIT}')`,
      [JSON.stringify(ids)],
    );
    const sentTotal = new Map(firsts.map(first => [first.sale_id, (JSON.parse(first.previous) as { total: number }).total]));
    return rows.map(row => toEditRecord(row, createdAt.get(row.sale_id), sentTotal.get(row.sale_id)));
  }

  /** Ediciones de ventas ya enviadas que todavía no viajan en ninguna jornada. */
  async function pendingSaleEdits(): Promise<SaleEditRecord[]> {
    const rows = await db.select<EditRow[]>(
      `SELECT * FROM sale_edits WHERE sent_export_id IS NULL AND id NOT IN ${setAsideRefs('edit')} ORDER BY edited_at, revision`,
    );
    return withSaleInfo(rows);
  }

  /** Ediciones (con su decisión) de esas ventas, de la más nueva a la más vieja. */
  async function listSaleEdits(saleIds: number[]): Promise<SaleEditRecord[]> {
    if (saleIds.length === 0) return [];
    const rows = await db.select<EditRow[]>(
      'SELECT * FROM sale_edits WHERE sale_id IN (SELECT value FROM json_each($1)) ORDER BY sale_id, revision DESC',
      [JSON.stringify(saleIds)],
    );
    return withSaleInfo(rows);
  }

  const editSale = (id: number, input: EditSaleInput, workerId: string, now: Date = new Date()) =>
    writable(() => editSaleNow(id, input, workerId, now));

  /**
   * Edita una venta propia. Sin enviar: se cambia en el sitio y la edición viaja dentro de la venta (bloque
   * `edit`, `previous` = revisión 0). Ya enviada: se guarda la venta completa nueva en `sale_edits`, que
   * viaja en `saleEdits[]` de la jornada del día; el stock se ajusta por Δ (ver `PRODUCTS_WITH_STOCK`).
   */
  async function editSaleNow(id: number, input: EditSaleInput, workerId: string, now: Date): Promise<SaleDetail> {
    const sale = await getSale(id);
    const blocked = blockedReason(sale);
    if (blocked) throw new Error(blocked);
    if (await isSetAside('sale', id)) throw new Error('Esta venta es de la base anterior del PC: ya no se puede editar.');
    const sent = await wasSent(id);
    const editedAt = now.toISOString();
    const caps = (await getCapabilities()).capabilities;
    // Una edición de venta ya enviada viaja en `saleEdits`: un PC viejo la ignoraría y la daría por buena.
    if (sent && !caps.saleEdits) throw new Error(NO_EDIT_SENT_NOTICE);
    if (sent) {
      const pending = await db.select<{ edited_at: string }[]>('SELECT edited_at FROM sale_edits WHERE sent_export_id IS NULL');
      const day = bogotaDate(now);
      if (pending.filter(row => bogotaDate(row.edited_at) === day).length >= MAX_EDITS_PER_WORKDAY) {
        throw new Error(`Máximo ${MAX_EDITS_PER_WORKDAY} ediciones por jornada; envía la jornada para seguir.`);
      }
    }

    const products = await listProducts();
    const barcodeRows = await db.select<{ id: number; barcode: string }[]>('SELECT id, barcode FROM products');
    const barcodes: Record<number, string> = Object.fromEntries(barcodeRows.map(row => [row.id, row.barcode]));
    const variantOf = new Map(barcodeRows.map(row => [row.barcode, row.id]));
    // Devoluciones declaradas no rechazadas: la venta no puede bajar de lo devuelto.
    const returnedMilli = new Map<number, number>();
    for (const report of await listReturnsForSales([id])) {
      if (report.validationStatus === 'rejected') continue;
      for (const item of report.items) {
        const variant = item.productId ? variantOf.get(item.productId) : undefined;
        if (variant !== undefined) returnedMilli.set(variant, (returnedMilli.get(variant) ?? 0) + (item.quantity_milli ?? item.quantity * QTY_SCALE));
      }
    }

    const anyMilli = input.items.some(line => line.qty_milli !== undefined);
    const { next, delta, deltaMilli } = buildEditedSale(sale, input, products, {
      returnedMilli, newCreditId: newIdempotencyKey,
      ...(anyMilli ? { allowFractional: caps.fractionalSales, decimals: await pcDecimals() } : {}),
    });
    if ((next.credit?.amount ?? 0) > (sale.credit?.amount ?? 0) && !caps.fiados) throw new Error(NO_FIADO_NOTICE);
    // Lo ya abonado no puede quedar por fuera del fiado: el abono no viajaría y la plata del día saldría doble.
    if (sale.credit) {
      const abonado = (await credits.listCreditPayments(sale.credit.id)).reduce((sum, payment) => sum + payment.amount, 0);
      if ((next.credit?.amount ?? 0) < abonado) {
        throw new Error(`Este fiado ya tiene abonos por ${formatMoney(abonado)}: no puede quedar por debajo de eso. Si devolvieron producto, pide al administrador que haga la devolución.`);
      }
    }
    const before = snapshotOf(sale, barcodes);
    const after = snapshotOf(next, barcodes);
    if (JSON.stringify(before) === JSON.stringify(after)) throw new Error('No hay cambios que guardar.');

    const revision = (sale.revision ?? 0) + 1;
    const editId = newIdempotencyKey();
    const note = input.note?.trim() || undefined;
    const original = sale.original ?? before;
    const saved: SaleDetail = {
      ...next,
      revision,
      original,
      edited_at: editedAt,
      // Sin enviar, el PC recibe este bloque con la venta; ya enviada, viaja en `saleEdits`.
      ...(sent ? {} : { edit: { id: editId, revision, edited_at: editedAt, reason: input.reason, ...(note ? { note } : {}), previous: original } }),
    };
    if (sent) delete saved.edit;
    // Primero la edición y luego la venta: si algo falla en medio, repetir la edición no duplica nada
    // (la fila lleva un id nuevo, pero la venta aún tiene la revisión anterior y el cálculo se rehace).
    // Un intento anterior que murió a medias dejó esta misma revisión sin venta: se quita para no restar dos veces.
    await db.execute('DELETE FROM sale_edits WHERE sale_id = $1 AND revision >= $2 AND sent_export_id IS NULL', [id, revision]);
    await db.execute(
      `INSERT INTO sale_edits (id, sale_id, worker_id, revision, edited_at, reason, note, previous, current, stock_delta, stock_delta_milli, sent_export_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [editId, id, workerId, revision, editedAt, input.reason, note ?? null, JSON.stringify(before),
        JSON.stringify({ sale: exportBody(next, barcodes), credit: exportCredit(next) }), JSON.stringify(delta),
        JSON.stringify(deltaMilli), sent ? null : INLINE_EDIT],
    );
    await db.execute('UPDATE sales SET data = $1 WHERE id = $2', [JSON.stringify(saved), id]);
    return getSale(id);
  }

  /**
   * Guarda lo que decidió el PC sobre las ediciones (`saleEditDecisions`). Idempotente: repetir la misma
   * decisión no cambia nada y una más vieja que la guardada no la pisa. Devuelve cuántas cambiaron.
   */
  const applySaleEditDecisions = (list: SaleEditDecision[]) => writable(async () => {
    let changed = 0;
    for (const item of list) {
      const [row] = await db.select<{ decision: string | null; decided_at: string | null }[]>(
        'SELECT decision, decided_at FROM sale_edits WHERE id = $1', [item.editId],
      );
      if (!row) continue;
      if (row.decided_at && Date.parse(row.decided_at) > Date.parse(item.at)) continue;
      if (row.decision === item.status && row.decided_at === item.at) continue;
      await db.execute(
        'UPDATE sale_edits SET decision = $1, decision_note = $2, decided_at = $3 WHERE id = $4',
        [item.status, item.note ?? null, item.at, item.editId],
      );
      changed += 1;
    }
    return changed;
  });

  const voidSale = (id: number, dto: VoidSaleDto) => writable(() => voidSaleNow(id, dto));

  async function voidSaleNow(id: number, dto: VoidSaleDto): Promise<SaleDetail> {
    const sale = await getSale(id);
    if (await wasSent(id)) {
      throw new Error('Esta venta ya se envió al administrador; pídele a él que la anule.');
    }
    if (sale.status !== 'completed') throw new Error('Solo se pueden anular ventas completadas.');
    if (!dto.reason.trim()) throw new Error('Indica el motivo de la anulación.');
    // Anularla dejaría por fuera la plata ya abonada: el PC nunca se enteraría de esos abonos.
    if (sale.credit?.id
      && (await db.select<unknown[]>('SELECT 1 FROM credit_payments WHERE credit_id = $1 LIMIT 1', [sale.credit.id])).length > 0) {
      throw new Error('Este fiado ya tiene abonos: no se puede anular. Envíala y pídele al administrador que haga la devolución.');
    }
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
      latitude: number; longitude: number; notes: string | null; phone: string | null;
      contact_name: string | null; neighborhood: string | null; business_type: string | null;
    }[]>(
      `SELECT id, name, address, city, latitude, longitude, notes, phone, contact_name, neighborhood, business_type
       FROM customers WHERE is_active = 1 ORDER BY created_at, name`,
    );
    return rows.map(row => ({
      id: row.id,
      name: row.name,
      address: row.address ?? '',
      municipality: row.city ?? '',
      coordinates: [row.latitude, row.longitude],
      ...(row.notes ? { notes: row.notes } : {}),
      ...(row.phone ? { phone: row.phone } : {}),
      ...(row.contact_name ? { contactName: row.contact_name } : {}),
      ...(row.neighborhood ? { neighborhood: row.neighborhood } : {}),
      ...(row.business_type ? { businessType: row.business_type } : {}),
    }));
  }

  /** Nombres de todas las tiendas, también las que ya no están en la ruta (pueden deber). */
  const allStoreNames = () => db.select<{ id: string; name: string }[]>('SELECT id, name FROM customers');

  const saveStore = (store: RouteStore, workerId: string, now: Date = new Date()) =>
    writable(() => saveStoreNow(store, workerId, now));

  async function saveStoreNow(store: RouteStore, workerId: string, now: Date): Promise<void> {
    await db.execute(
      `INSERT INTO customers (id, name, address, city, latitude, longitude, created_by, created_at,
                              phone, contact_name, neighborhood, business_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, address = excluded.address,
         city = excluded.city, latitude = excluded.latitude, longitude = excluded.longitude,
         phone = COALESCE(excluded.phone, customers.phone),
         contact_name = COALESCE(excluded.contact_name, customers.contact_name),
         neighborhood = COALESCE(excluded.neighborhood, customers.neighborhood),
         business_type = COALESCE(excluded.business_type, customers.business_type)`,
      [store.id, store.name, store.address, store.municipality,
        store.coordinates[0], store.coordinates[1], workerId, now.toISOString(),
        store.phone?.trim() || null, store.contactName?.trim() || null,
        store.neighborhood?.trim() || null, store.businessType?.trim() || null],
    );
  }

  /**
   * Con `since`, solo los informes desde esa fecha, los que no se han enviado
   * y los diez últimos: son los que usa el portal. Cargar varios años de
   * informes en cada pantalla tardaba segundos.
   */
  const listReports = (workerId: string, since?: string) => db.select<WorkerStoreReport[]>(
    `SELECT worker_id, customer_id AS store_id, report_date, outcome, no_sale_reason,
            sales_total, notes, submitted_at
     FROM visits WHERE worker_id = $1
     ${since === undefined ? '' : `AND (report_date >= $2
       OR ${REPORT_KEY} NOT IN (SELECT key FROM sent_reports)
       OR rowid IN (SELECT rowid FROM visits WHERE worker_id = $1
                    ORDER BY report_date DESC, submitted_at DESC LIMIT 10))`}
     ORDER BY report_date, submitted_at`,
    since === undefined ? [workerId] : [workerId, since],
  );

  const countReports = async (workerId: string) => {
    const [row] = await db.select<{ total: number }[]>(
      'SELECT COUNT(*) AS total FROM visits WHERE worker_id = $1', [workerId],
    );
    return row?.total ?? 0;
  };

  const saveReports = (reports: WorkerStoreReport[]) => writable(() => saveReportsNow(reports));

  async function saveReportsNow(reports: WorkerStoreReport[]): Promise<void> {
    for (const batch of insertBatches(reports.map(report => ({
      worker_id: report.worker_id,
      customer_id: report.store_id,
      report_date: report.report_date,
      outcome: report.outcome,
      no_sale_reason: report.no_sale_reason,
      sales_total: report.sales_total,
      notes: report.notes,
      submitted_at: report.submitted_at,
    })))) {
      await insertRows('visits', batch, `ON CONFLICT (worker_id, customer_id, report_date) DO UPDATE SET
        outcome = excluded.outcome, no_sale_reason = excluded.no_sale_reason,
        sales_total = excluded.sales_total, notes = excluded.notes,
        submitted_at = excluded.submitted_at`);
    }
  }

  // ---------- Informes de devolución ----------

  /** Los informes del vendedor, del más reciente al más antiguo. */
  async function listReturnReports(workerId: string): Promise<ReturnReportRecord[]> {
    const rows = await db.select<ReturnRow[]>(
      'SELECT * FROM return_reports WHERE worker_id = $1 ORDER BY report_date DESC, created_at DESC',
      [workerId],
    );
    return rows.map(toReturnReport);
  }

  /** Los que todavía no viajan en ninguna jornada. */
  async function pendingReturnReports(): Promise<ReturnReportRecord[]> {
    const rows = await db.select<ReturnRow[]>(
      `SELECT * FROM return_reports WHERE sent_export_id IS NULL AND id NOT IN ${setAsideRefs('return')} ORDER BY created_at`,
    );
    return rows.map(toReturnReport);
  }

  const saveReturnReport = (report: ReturnReportRecord) => writable(async () => {
    if (report.items.length === 0 || report.items.length > MAX_ITEMS) throw new Error('El informe no tiene productos válidos.');
    const [existing] = await db.select<{ sent_export_id: string | null }[]>(
      'SELECT sent_export_id FROM return_reports WHERE id = $1', [report.id],
    );
    if (existing?.sent_export_id) throw new Error('Este informe ya se envió a la oficina y no se puede cambiar.');
    if (await isSetAside('return', report.id) || (report.saleLocalId != null && await isSetAside('sale', report.saleLocalId))) {
      throw new Error('Esto es de la base anterior del PC y ya no se envía: haz un informe nuevo sin esa venta.');
    }
    await db.execute(
      `INSERT INTO return_reports (id, worker_id, created_at, report_date, store_id, store_name, reason, note, items,
         kind, sale_local_id, sale_invoice, sale_created_at, sale_total)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (id) DO UPDATE SET report_date = excluded.report_date, store_id = excluded.store_id,
         store_name = excluded.store_name, reason = excluded.reason, note = excluded.note, items = excluded.items,
         kind = excluded.kind, sale_local_id = excluded.sale_local_id, sale_invoice = excluded.sale_invoice,
         sale_created_at = excluded.sale_created_at, sale_total = excluded.sale_total
       WHERE return_reports.sent_export_id IS NULL`,
      [report.id, report.workerId, report.createdAt, report.reportDate, report.storeId ?? null,
        report.storeName, report.reason, report.note ?? null, JSON.stringify(report.items),
        report.kind ?? 'return', report.saleLocalId ?? null, report.saleInvoice ?? null,
        report.saleCreatedAt ?? null, report.saleTotal ?? null],
    );
  });

  /** La tienda y los ids con los que se le vendió antes de que volviera del PC con su número. */
  async function storeIdsOf(storeId: string): Promise<string[]> {
    return [storeId, ...[...await storeAliases(db)].filter(([, pc]) => pc === storeId).map(([local]) => local)];
  }

  /** Ventas completadas de una tienda (últimos `days` días) para elegir de cuál viene la devolución. */
  async function listSalesForReturn(storeId: string, now: Date = new Date(), days = 60): Promise<SaleOption[]> {
    const since = new Date(now.getTime() - days * 86_400_000).toISOString();
    const ids = await storeIdsOf(storeId);
    const rows = await db.select<{ id: number; data: string }[]>(
      `SELECT id, data FROM sales
       WHERE json_extract(data, '$.store_id') IN (SELECT value FROM json_each($1)) AND json_extract(data, '$.status') = 'completed'
         AND json_extract(data, '$.created_at') >= $2 AND id NOT IN ${setAsideRefs('sale')}
       ORDER BY id DESC LIMIT 100`,
      [JSON.stringify(ids), since],
    );
    if (rows.length === 0) return [];
    const barcodes = new Map((await db.select<{ id: number; barcode: string }[]>('SELECT id, barcode FROM products'))
      .map(product => [product.id, product.barcode]));
    // Variantes «Caja» del último inventario del PC: admiten devolución en fracciones aunque se vendieran enteras.
    const cajas = new Set((await db.select<{ barcode: string }[]>('SELECT barcode FROM snapshot_products WHERE fractional = 1'))
      .map(row => row.barcode));
    return rows.map(row => {
      const sale = toSale(row);
      // Neto por línea como lo reparte el PC (descuento global proporcional): base del valor estimado de la devolución.
      const nets = netPerLine(sale, sale.items);
      return {
        saleLocalId: row.id,
        createdAt: sale.created_at,
        total: sale.total,
        lines: sale.items.map((item, index) => {
          const productId = barcodes.get(item.variant_id) ?? `SIN-CODIGO-${item.variant_id}`;
          return {
            productId,
            name: sale.item_names.find(name => name.item_id === item.id)?.product_name ?? 'Producto',
            quantity: item.quantity,
            ...(item.qty_milli !== undefined ? { quantity_milli: item.qty_milli } : {}),
            // Sin neto coherente (venta que no cuadra) no se da precio: la pantalla no muestra un valor inventado.
            ...(nets ? { unitPrice: item.unit_price, netValue: nets[index] } : {}),
            ...(item.qty_milli !== undefined || cajas.has(productId) ? { fractional: true as const } : {}),
          };
        }),
      };
    });
  }

  /** Informes (devoluciones y arrepentimientos) atribuidos a esas ventas, para el historial. */
  async function listReturnsForSales(saleIds: number[]): Promise<ReturnReportRecord[]> {
    if (saleIds.length === 0) return [];
    const marks = saleIds.map((_, index) => `$${index + 1}`).join(', ');
    const rows = await db.select<ReturnRow[]>(
      `SELECT * FROM return_reports WHERE sale_local_id IN (${marks}) ORDER BY report_date DESC, created_at DESC`,
      saleIds,
    );
    return rows.map(toReturnReport);
  }

  /**
   * Guarda lo que decidió el PC (`returnValidations`). Idempotente; una decisión más vieja que la
   * ya guardada no la pisa. Devuelve cuántos informes cambiaron.
   */
  const applyReturnValidations = (list: ReturnValidation[]) => writable(async () => {
    let changed = 0;
    for (const item of list) {
      const [row] = await db.select<{
        validated_at: string | null; validation_status: string | null; link: string | null;
        validation_origin: string | null; money_returned: number | null; linked_sale_local_id: number | null;
      }[]>(
        `SELECT validated_at, validation_status, link, validation_origin, money_returned, linked_sale_local_id
         FROM return_reports WHERE id = $1`, [item.reportId],
      );
      if (!row) continue;
      if (row.validated_at && Date.parse(row.validated_at) > Date.parse(item.at)) continue;
      if (row.validation_status === item.status && row.validated_at === item.at && (row.link ?? null) === (item.link ?? null)
        && (row.validation_origin ?? null) === (item.origin ?? null) && Boolean(row.money_returned) === Boolean(item.moneyReturned)
        && (row.linked_sale_local_id ?? null) === (item.saleLocalId ?? null)) continue;
      await db.execute(
        `UPDATE return_reports SET validation_status = $1, accepted_qty = $2, validation_note = $3, validated_at = $4, link = $5,
           validation_origin = $6, money_returned = $7, linked_sale_local_id = $8
         WHERE id = $9`,
        [item.status, item.acceptedQty, item.note ?? null, item.at, item.link ?? null,
          item.origin ?? null, item.moneyReturned ? 1 : null, item.saleLocalId ?? null, item.reportId],
      );
      changed += 1;
    }
    return changed;
  });

  const deleteReturnReport = (id: string) => writable(async () => {
    const [existing] = await db.select<{ sent_export_id: string | null }[]>(
      'SELECT sent_export_id FROM return_reports WHERE id = $1', [id],
    );
    if (existing?.sent_export_id) throw new Error('Este informe ya se envió a la oficina y no se puede eliminar.');
    await db.execute('DELETE FROM return_reports WHERE id = $1 AND sent_export_id IS NULL', [id]);
  });

  // ---------- Agenda del trabajador ----------

  /** La última agenda válida guardada de ese trabajador, con el primer día en que llegó. */
  async function getAgenda(workerId: string): Promise<{ agenda: Agenda; firstDay: string; fetchedAt: string } | null> {
    const [row] = await db.select<{ data: string; first_day: string; fetched_at: string }[]>(
      'SELECT data, first_day, fetched_at FROM agenda WHERE worker_id = $1', [workerId],
    );
    if (!row) return null;
    try {
      return { agenda: JSON.parse(row.data) as Agenda, firstDay: row.first_day, fetchedAt: row.fetched_at };
    } catch {
      return null;
    }
  }

  /** Guarda la agenda; una más vieja que la que ya hay no la pisa. Devuelve true si cambió algo. */
  const CAPABILITIES_KEY = 'pc_capabilities';

  /** Lo que el PC declaró entender (`agenda.json.capabilities`); sin noticias = todo apagado. */
  async function getCapabilities(): Promise<StoredCapabilities> {
    const [row] = await db.select<{ value: string }[]>('SELECT value FROM meta WHERE key = $1', [CAPABILITIES_KEY]);
    return parseStoredCapabilities(row?.value);
  }

  /**
   * Guarda las capacidades que trae una agenda. Sigue a la agenda más reciente (`at` = su `updatedAt`):
   * una más vieja no vuelve a encender lo que un PC más nuevo apagó. Devuelve true si algo cambió.
   */
  const saveCapabilities = (capabilities: PcCapabilities, at: string) => writable(async () => {
    const stored = await getCapabilities();
    const incoming = Date.parse(at);
    if (!Number.isFinite(incoming)) return false;
    if (stored.at && Date.parse(stored.at) > incoming && Date.parse(stored.at) <= Date.now() + 86_400_000) return false;
    const same = JSON.stringify(stored.capabilities) === JSON.stringify(capabilities);
    if (same && stored.at === at) return false;
    await db.execute(
      'INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      [CAPABILITIES_KEY, JSON.stringify({ capabilities, at })],
    );
    return !same;
  });

  const saveAgenda = (agenda: Agenda, today: string, now: Date = new Date()) => writable(async () => {
    const [existing] = await db.select<{ updated_at: string }[]>(
      'SELECT updated_at FROM agenda WHERE worker_id = $1', [agenda.workerId],
    );
    // Una agenda «del futuro» (el PC tenía mal la fecha) no puede bloquear para siempre las siguientes.
    if (existing && Date.parse(existing.updated_at) > Date.parse(agenda.updatedAt)
      && Date.parse(existing.updated_at) <= now.getTime() + 86_400_000) return false;
    if (existing && existing.updated_at === agenda.updatedAt) return false;
    await db.execute(
      `INSERT INTO agenda (worker_id, role, updated_at, data, first_day, fetched_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (worker_id) DO UPDATE SET role = excluded.role, updated_at = excluded.updated_at,
         data = excluded.data, fetched_at = excluded.fetched_at`,
      [agenda.workerId, agenda.role, agenda.updatedAt, JSON.stringify(agenda), today, now.toISOString()],
    );
    return true;
  });

  const listTaskDone = (from: string, to: string) => db.select<{ entry_id: string; day: string }[]>(
    'SELECT entry_id, day FROM agenda_task_done WHERE day >= $1 AND day <= $2', [from, to],
  );

  const setTaskDone = (entryId: string, day: string, done: boolean) => writable(async () => {
    if (done) await db.execute('INSERT OR IGNORE INTO agenda_task_done (entry_id, day) VALUES ($1, $2)', [entryId, day]);
    else await db.execute('DELETE FROM agenda_task_done WHERE entry_id = $1 AND day = $2', [entryId, day]);
  });

  // ---------- Resultados de entrega ----------

  const DELIVERY_SELECT = 'SELECT * FROM delivery_results';

  async function listDeliveryResults(workerId: string, sinceDay?: string): Promise<DeliveryResultRecord[]> {
    const rows = await db.select<DeliveryRow[]>(
      `${DELIVERY_SELECT} WHERE worker_id = $1 ${sinceDay ? 'AND (entry_day >= $2 OR sent_export_id IS NULL)' : ''} ORDER BY at DESC`,
      sinceDay ? [workerId, sinceDay] : [workerId],
    );
    return rows.map(toDeliveryResult);
  }

  async function pendingDeliveryResults(): Promise<DeliveryResultRecord[]> {
    const rows = await db.select<DeliveryRow[]>(
      `${DELIVERY_SELECT} WHERE sent_export_id IS NULL AND id NOT IN ${setAsideRefs('delivery')} ORDER BY at`,
    );
    return rows.map(toDeliveryResult);
  }

  const saveDeliveryResult = (result: DeliveryResultRecord) => writable(async () => {
    const [existing] = await db.select<{ sent_export_id: string | null }[]>(
      'SELECT sent_export_id FROM delivery_results WHERE id = $1', [result.id],
    );
    if (existing?.sent_export_id) throw new Error('Este resultado ya se envió a la oficina y no se puede cambiar.');
    // Marcarlo otra vez es una acción nueva, ya con la base actual del PC: vuelve a viajar.
    await db.execute("DELETE FROM set_aside WHERE kind = 'delivery' AND ref = $1", [result.id]);
    // Cobrar al entregar: lo cobrado es un abono a ese fiado, con el mismo id que el resultado
    // (marcar de nuevo antes de enviar lo reemplaza; no se suma dos veces).
    if (result.creditId) await credits.setDeliveryPayment(result);
    await db.execute(
      `INSERT INTO delivery_results (id, worker_id, sale_id, entry_day, status, reason, note, at, collected, partial, partial_items)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (id) DO UPDATE SET status = excluded.status, reason = excluded.reason, note = excluded.note,
         at = excluded.at, collected = excluded.collected, partial = excluded.partial, partial_items = excluded.partial_items
       WHERE delivery_results.sent_export_id IS NULL`,
      [result.id, result.workerId, result.saleId, result.entryDay, result.status, result.reason ?? null,
        result.note ?? null, result.at, result.collected ?? null,
        result.status === 'delivered' && result.partial && result.items?.length ? 1 : null,
        result.status === 'delivered' && result.partial && result.items?.length ? JSON.stringify(result.items) : null],
    );
  });

  /** Ventas completadas por día y tienda dentro de un rango de días de Colombia, y cuántas no se han enviado. */
  async function salesByDayStore(from: string, to: string) {
    const day = "date(json_extract(data, '$.created_at'), '-5 hours')";
    const rows = await db.select<{ day: string; store_id: string | null; sales: number; total: number; unsent: number }[]>(
      `SELECT ${day} AS day, json_extract(data, '$.store_id') AS store_id, COUNT(*) AS sales,
              COALESCE(SUM(json_extract(data, '$.total')), 0) AS total,
              SUM(CASE WHEN id NOT IN (SELECT sale_id FROM sent_sales) AND id NOT IN ${setAsideRefs('sale')}
                       THEN 1 ELSE 0 END) AS unsent
       FROM sales
       WHERE json_extract(data, '$.status') = 'completed' AND ${day} >= $1 AND ${day} <= $2
       GROUP BY 1, 2`,
      [from, to],
    );
    return rows.map(row => ({ day: row.day, storeId: row.store_id, sales: row.sales, total: row.total, unsent: row.unsent ?? 0 }));
  }

  /** Varias filas con las mismas columnas en una sola instrucción. */
  async function insertRows(table: string, rows: Record<string, unknown>[], suffix = '') {
    const columns = Object.keys(rows[0]);
    let next = 0;
    const groups = rows.map(() => `(${columns.map(() => `$${++next}`).join(', ')})`);
    await db.execute(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${groups.join(', ')} ${suffix}`,
      rows.flatMap(row => columns.map(column => row[column])),
    );
  }

  /** Ventas e informes que todavía no se han enviado. */
  async function pendingWork(reports: WorkerStoreReport[]) {
    // Se filtra en SQLite: traer todas las ventas para descartarlas tarda con un año de datos.
    const unsent = await db.select<{ id: number; data: string }[]>(
      `SELECT id, data FROM sales WHERE id IN (${UNSENT_IDS}) ORDER BY id DESC`,
    );
    const rows = await db.select<{ key: string }[]>(
      `SELECT key FROM sent_reports WHERE key IN (SELECT value FROM json_each($1))
       UNION SELECT ref FROM set_aside WHERE kind = 'visit' AND ref IN (SELECT value FROM json_each($1))`,
      [JSON.stringify(reports.map(reportKey))],
    );
    const sentReports = new Set(rows.map(row => row.key));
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
      `${WORKDAY_JSON}
       WHERE s.shift_id NOT IN (${APPLIED_SHIFTS}) AND s.shift_id NOT IN ${setAsideRefs('shift')}
       ORDER BY s.export_row, s.position`,
    );
    return rows.map(row => JSON.parse(row.workday) as WorkdayExport);
  }

  /**
   * Jornadas ya cerradas, de la más reciente a la más antigua. Solo lee el
   * resumen de cada una; el archivo completo se pide con `getExport`. Ninguna
   * se borra.
   */
  async function listExports(query: { from?: string; page: number; pageSize: number }) {
    const from = query.from ?? '';
    const [count] = await db.select<{ total: number }[]>(
      'SELECT COUNT(*) AS total FROM shifts WHERE opened_on >= $1', [from],
    );
    const items = await db.select<{
      export_id: string; date: string; closed_at: string; sales: number; amount: number; confirmed: number;
    }[]>(
      `SELECT export_id, opened_on AS date, closed_at, sales, amount,
              shift_id IN (${APPLIED_SHIFTS}) AS confirmed
       FROM shifts WHERE opened_on >= $1
       ORDER BY export_row DESC, position DESC LIMIT $2 OFFSET $3`,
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
      `${WORKDAY_JSON} WHERE s.export_id = $1 LIMIT 1`,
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
      `${UNSENT_IDS} LIMIT 1`,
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

  /** Liga filas (por id) a la jornada que las lleva; solo las que siguen sin enviar. */
  async function markSent(table: 'return_reports' | 'sale_edits' | 'delivery_results', ids: readonly string[], exportId: string) {
    if (ids.length === 0) return;
    await db.execute(
      `UPDATE ${table} SET sent_export_id = $1 WHERE id IN (SELECT value FROM json_each($2)) AND sent_export_id IS NULL`,
      [exportId, JSON.stringify(ids)],
    );
  }

  /** Genera las jornadas pendientes. Quedan marcadas como enviadas al guardarse. */
  const closeWorkday = (
    worker: WorkerProfile,
    reports: WorkerStoreReport[],
    stores: RouteStore[],
    now: Date = new Date(),
    timings: VisitTiming[] = [],
  ) => writable(() => closeWorkdayNow(worker, reports, stores, now, timings));

  async function closeWorkdayNow(
    worker: WorkerProfile,
    reports: WorkerStoreReport[],
    stores: RouteStore[],
    now: Date = new Date(),
    timings: VisitTiming[] = [],
  ): Promise<WorkdayExport[]> {
    const { sales, reports: unsentReports } = await pendingWork(reports);
    const barcodes = Object.fromEntries(
      (await allProducts()).map(product => [product.id, product.barcode]),
    );
    const returnReports = await pendingReturnReports();
    const deliveryResults = await pendingDeliveryResults();
    const saleEdits = await pendingSaleEdits();
    const capabilities = (await getCapabilities()).capabilities;
    const creditPayments = await credits.exportablePayments(sales);
    const workdays = buildMobileWorkdays({
      worker,
      sales: sales.map(sale => ({ sale, barcodes })),
      reports: unsentReports,
      stores,
      now,
      timings,
      catalogSnapshotId: await latestSnapshotId(),
      returnReports,
      deliveryResults,
      saleEdits,
      creditPayments,
      capabilities,
      baseId: (await baseState()).get('base_id'),
    });
    if (workdays.length === 0) throw new Error('No hay ventas ni visitas nuevas para enviar.');
    if (workdays.some(workday => (workday.saleEdits?.length ?? 0) > MAX_EDITS_PER_WORKDAY)) {
      throw new Error(`Hay más de ${MAX_EDITS_PER_WORKDAY} ediciones de ventas en un mismo día.`);
    }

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
    // Cada informe de devolución, edición de una venta ya enviada, abono y resultado de entrega queda ligado a la jornada que lo
    // lleva (desde ahí no se editan). Una sola sentencia por jornada y tabla (antes una por fila: cada una era su propia
    // escritura en disco y con 90 abonos pendientes el cierre tardaba más de un segundo). Idempotente: solo los aún sin enviar.
    for (const workday of workdays) {
      await markSent('return_reports', (workday.returnReports ?? []).map(report => report.id), workday.export_id);
      await markSent('sale_edits', (workday.saleEdits ?? []).map(edit => edit.id), workday.export_id);
      await credits.markPaymentsSent((workday.creditPayments ?? []).map(payment => payment.id), workday.export_id);
      await markSent('delivery_results', (workday.deliveryResults ?? []).map(result => result.id), workday.export_id);
    }
    return workdays;
  }

  /**
   * Aplica el inventario del administrador. Los productos nuevos solo se crean
   * si el archivo trae su precio.
   */
  const applyInventory = (raw: unknown, workerId?: string) =>
    writable(() => applyInventoryNow(raw, workerId));

  async function applyInventoryNow(
    raw: unknown,
    workerId?: string,
  ): Promise<AppliedInventory> {
    const snapshot = parseInventorySnapshot(raw);
    const state = await baseState();
    const current = state.get('base_id');
    const base = snapshotBaseOf(snapshot);
    const seq = Number.isSafeInteger(snapshot.snapshot_seq) && snapshot.snapshot_seq! > 0 ? snapshot.snapshot_seq! : null;
    const storedSeq = Number(state.get('snapshot_seq') ?? 0);
    const generatedAt = typeof snapshot.generated_at === 'string' && !Number.isNaN(Date.parse(snapshot.generated_at))
      ? snapshot.generated_at : null;
    const switching = base !== null && current !== undefined && base !== current;
    const hasSnapshot = (await db.select<unknown[]>('SELECT 1 FROM snapshots LIMIT 1')).length > 0;
    if (switching) {
      // Volver a una base ya retirada solo con un inventario posterior: un archivo viejo que quedó en Drive no la revive.
      const retired = state.get(`retired:${base}`);
      if (retired !== undefined) {
        const before = JSON.parse(retired) as { seq?: number };
        const lastAt = state.get('generated_at');
        const newer = generatedAt !== null && lastAt !== undefined
          ? Date.parse(generatedAt) > Date.parse(lastAt)
          : seq !== null && seq > (before.seq ?? 0);
        if (!newer) throw new OlderInventoryError();
      }
    } else if (hasSnapshot && seq !== null && seq < storedSeq) {
      throw new OlderInventoryError();
    }

    // Los códigos que ya existen (solo ellos pueden seguir sin precio).
    const known = new Set(
      (await db.select<{ barcode: string }[]>('SELECT barcode FROM products')).map(product => product.barcode),
    );
    const withoutPrice: string[] = [];
    const priced: { barcode: string; name: string; price: number }[] = [];
    let updated = 0;
    // Un código repetido no se mezcla en silencio: vale la primera aparición (como en el stock) y se informa.
    const first = new Map<string, string>();
    const repeated = new Map<string, string[]>();
    for (const entry of snapshot.products) {
      const seen = first.get(entry.barcode);
      if (seen !== undefined) {
        repeated.set(entry.barcode, [...(repeated.get(entry.barcode) ?? [seen]), entry.name]);
        continue;
      }
      first.set(entry.barcode, entry.name);
      const price = (entry as { price?: unknown }).price;
      const hasPrice = typeof price === 'number' && Number.isSafeInteger(price) && price >= 0;
      if (hasPrice) {
        priced.push({ barcode: entry.barcode, name: entry.name, price });
      } else if (!known.has(entry.barcode)) {
        withoutPrice.push(entry.name);
        continue;
      }
      updated += 1;
    }
    const duplicated = [...repeated].map(([barcode, names]) => `${barcode}: ${names.join(' / ')}`);

    // Las tiendas de los demás vendedores no se guardan en este celular.
    const { route_stores: routeStores, ...stored } = snapshot;
    const route = workerId && Array.isArray(routeStores) ? routeRows(routeStores, workerId) : null;
    let baseSwitch: AppliedInventory['baseSwitch'];
    if (switching) {
      const [row] = await db.select<{ total: number }[]>(
        `SELECT COUNT(*) AS total FROM sales WHERE id IN (${UNSENT_IDS}) AND json_extract(data, '$.status') = 'completed'`,
      );
      baseSwitch = { unsentSales: row?.total ?? 0, exportIds: [] };
    }
    // Teléfono corregido aquí: si el PC sigue mandando el mismo de la vez anterior, gana la corrección.
    const pcPhones = (route ?? []).flatMap(store => (store.phone ? [[store.id, store.phone] as const] : []));
    const corrected: [string, string][] = [];
    if (pcPhones.length > 0 && !switching) {
      const last = new Map((await db.select<{ key: string; value: string }[]>(
        "SELECT key, value FROM base_state WHERE key LIKE 'pcphone:%'",
      )).map(row => [row.key, String(row.value)]));
      const local = new Map((await db.select<{ id: string; phone: string | null }[]>(
        'SELECT id, phone FROM customers',
      )).map(row => [row.id, row.phone]));
      for (const [id, phone] of pcPhones) {
        const mine = local.get(id);
        if (mine && mine !== phone && last.get(`pcphone:${id}`) === phone) corrected.push([id, mine]);
      }
    }

    // Una sola sentencia: el disparador `inventory_inbox_apply` hace toda la importación, o no hace nada.
    await db.execute('INSERT INTO inventory_inbox (data) VALUES ($1)', [JSON.stringify({
      snapshot: stored, priced, route, worker_id: workerId ?? null, now: new Date().toISOString(),
      base_id: base, seq, generated_at: generatedAt,
      switch_from: switching ? current : null,
      retired: switching ? JSON.stringify({ seq: storedSeq }) : null,
    })]);
    for (const [id, phone] of corrected) await db.execute('UPDATE customers SET phone = $2 WHERE id = $1', [id, phone]);
    for (const [id, phone] of pcPhones) {
      await db.execute('INSERT OR REPLACE INTO base_state (key, value) VALUES ($1, $2)', [`pcphone:${id}`, phone]);
    }
    // La oficina puede renombrar una tienda creada aquí: la local toma el nombre del PC para que sigan
    // siendo una sola (misma deuda, una sola vez en la ruta).
    if (Array.isArray(snapshot.store_links) && snapshot.store_links.length > 0) {
      await db.execute(
        `UPDATE customers SET name = pc.name, city = pc.city
           FROM (SELECT json_extract(l.value, '$.local_id') AS local_id, c.name, c.city
                   FROM json_each($1) l
                   JOIN customers c ON c.id = CAST(json_extract(l.value, '$.customer_id') AS TEXT) AND c.is_active = 1) AS pc
          WHERE customers.id = pc.local_id`,
        [JSON.stringify(snapshot.store_links)],
      );
    }
    if (baseSwitch) baseSwitch.exportIds = await setAsideExportIds();
    return {
      generatedOn: snapshot.generated_on, updated, received: snapshot.products.length, withoutPrice, duplicated,
      ...(baseSwitch ? { baseSwitch } : {}),
    };
  }

  /**
   * Las tiendas del PC como están hoy. Las del PC se identifican por el número de cliente; las creadas en el
   * celular (`store-…`) no se tocan.
   */
  function routeRows(all: SnapshotStore[], workerId: string) {
    return all.filter(store => store?.worker_id === workerId
      && Number.isSafeInteger(store.customer_id) && typeof store.name === 'string' && store.name.trim())
      .map(store => {
        // El PC guarda «dirección, municipio» en un solo campo.
        const parts = (store.address ?? '').split(',').map(part => part.trim()).filter(Boolean);
        const city = parts.length > 1 ? parts.pop()! : '';
        return {
          id: String(store.customer_id), name: store.name.trim(), address: parts.join(', '), city,
          latitude: store.latitude ?? 0, longitude: store.longitude ?? 0,
          notes: store.notes?.trim() || null, phone: store.phone?.trim() || null,
        };
      });
  }

  /** Las filas de cada tabla, por páginas: nunca está todo el respaldo en memoria. */
  async function* tableRows(): AsyncGenerator<BackupRow> {
    for (const table of BACKUP_TABLES) {
      let after = 0;
      for (;;) {
        const rows = await db.select<(Record<string, unknown> & { _rowid: number })[]>(
          `SELECT rowid AS _rowid, * FROM ${table} WHERE rowid > $1 ORDER BY rowid LIMIT $2`,
          [after, PAGE_ROWS[table]],
        );
        if (rows.length === 0) break;
        after = rows[rows.length - 1]._rowid;
        for (const { _rowid, ...row } of rows) yield [table, row];
      }
    }
  }

  const backupHeader = (now: Date, workerId?: string): BackupHeader => ({
    type: 'mobile_backup',
    schema_version: schemaVersion,
    generated_at: now.toISOString(),
    // Sin informes ni jornadas, es lo único que dice de quién son las ventas.
    ...(workerId ? { worker_id: workerId } : {}),
  });

  /** Entrega las filas a `consume` sin que nadie escriba mientras tanto. */
  const streamBackup = <T>(
    consume: (header: BackupHeader, rows: AsyncIterable<BackupRow>) => Promise<T>,
    now: Date = new Date(),
    workerId?: string,
  ) => serial(() => consume(backupHeader(now, workerId), tableRows()));

  /** El respaldo entero en un objeto (formato anterior, en JSON). */
  const exportBackup = (now: Date = new Date(), workerId?: string) =>
    streamBackup(async (header, rows): Promise<MobileBackup> => {
      const tables = Object.fromEntries(BACKUP_TABLES.map(table => [table, [] as unknown[]]));
      for await (const [table, row] of rows) tables[table].push(row);
      return { ...header, ...tables } as unknown as MobileBackup;
    }, now, workerId);

  /**
   * Restaura un respaldo en un celular sin ventas (equipo nuevo o
   * reinstalado). Conserva los ids de las ventas: el administrador los usa
   * para no importar dos veces la misma venta.
   */
  /** true si una restauración se cortó a mitad: hay que volver a restaurar. */
  const isRestoreIncomplete = () => restoreInProgress();

  /** Restaura un respaldo en formato anterior, ya leído. */
  const restoreBackup = async (raw: unknown, workerId?: string) => {
    const backup = parseMobileBackup(raw, schemaVersion);
    const { products, sales, snapshots, exports, customers, visits, sale_edits, credit_payments, base_state, set_aside, return_reports, delivery_results, agenda, agenda_task_done, ...header } = backup;
    const tables = {
      products, sales, snapshots, exports, customers, visits, sale_edits: sale_edits ?? [], credit_payments: credit_payments ?? [],
      base_state: base_state ?? [], set_aside: set_aside ?? [],
      return_reports: return_reports ?? [], delivery_results: delivery_results ?? [],
      agenda: agenda ?? [], agenda_task_done: agenda_task_done ?? [],
    };
    return restoreFrom({
      header,
      async *rows() {
        for (const table of BACKUP_TABLES) {
          for (const row of tables[table] as Record<string, unknown>[]) yield [table, row] as BackupRow;
        }
      },
    }, workerId);
  };

  /**
   * Restaura leyendo el archivo dos veces: la primera solo comprueba (un
   * archivo dañado o cortado no toca nada) y la segunda escribe.
   */
  const restoreFrom = (source: BackupSource, workerId?: string) => serial(async () => {
    checkHeader(source.header, schemaVersion);
    const { sales, owners } = await validateBackupRows(source);
    // Las ventas sin enviar saldrían a nombre de quien usa este celular.
    const other = workerId && [...owners].find(id => id !== workerId);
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
        ['return_reports', 'devoluciones'], ['delivery_results', 'entregas'],
      ] as const) {
        // Las tiendas que llegan del PC al vincular no son trabajo del celular: solo cuentan las creadas aquí.
        const where = table === 'customers' ? " WHERE id LIKE 'store-%'" : '';
        const [{ count }] = await db.select<{ count: number }[]>(`SELECT COUNT(*) AS count FROM ${table}${where}`);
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
    await db.execute('DELETE FROM snapshot_products');
    let table: BackupTable | null = null;
    let buffer: Record<string, unknown>[] = [];
    let chars = 0;
    // De una en una, un año de ventas tardaba minuto y medio en el celular.
    const flush = async () => {
      for (const rows of insertBatches(buffer)) await insertRows(table!, rows);
      buffer = [];
      chars = 0;
    };
    for await (const [next, row] of source.rows()) {
      if (next !== table || buffer.length >= BATCH_ROWS || chars >= BATCH_CHARS) {
        await flush();
        table = next as BackupTable;
      }
      buffer.push(row);
      chars += rowChars(row);
    }
    await flush();
    // La tabla aplanada no viaja en el respaldo: se rehace con el último inventario restaurado.
    for (const statement of REBUILD_SNAPSHOT_PRODUCTS) await db.execute(statement);
    await db.execute('DELETE FROM meta WHERE key = $1', [RESTORE_MARKER]);
    return { sales, generatedAt: source.header.generated_at };
  });

  /**
   * Cada fila debe poder insertarse: columnas que existen, obligatorias
   * presentes, textos JSON legibles y referencias (visita → tienda) que estén
   * en el respaldo. Devuelve además de quién son los datos.
   */
  async function validateBackupRows(source: BackupSource) {
    const damaged = (detail: string) => new Error(`El respaldo está dañado (${detail}).`);
    const schemas = new Map<string, {
      known: Set<string>; required: string[]; references: { table: string; from: string; to: string }[];
    }>();
    for (const table of BACKUP_TABLES) {
      const info = await db.select<{ name: string; type: string; notnull: number; dflt_value: unknown; pk: number }[]>(
        `PRAGMA table_info(${table})`,
      );
      // Un único INTEGER PRIMARY KEY lo asigna SQLite si falta; el resto de
      // columnas NOT NULL sin valor por defecto debe venir en el respaldo.
      const keyColumns = info.filter(column => column.pk > 0);
      const autoId = keyColumns.length === 1 && keyColumns[0].type.toUpperCase() === 'INTEGER'
        ? keyColumns[0].name
        : null;
      schemas.set(table, {
        known: new Set(info.map(column => column.name)),
        required: info
          .filter(column => column.name !== autoId)
          .filter(column => (column.notnull || column.pk > 0) && column.dflt_value === null)
          .map(column => column.name),
        references: await db.select<{ table: string; from: string; to: string }[]>(`PRAGMA foreign_key_list(${table})`),
      });
    }

    const owners = new Set<string>();
    if (source.header.worker_id) owners.add(source.header.worker_id);
    // «tabla.columna» → valores presentes, y los que se necesitan.
    const present = new Map<string, Set<unknown>>();
    const needed = new Map<string, { from: string; values: Set<unknown> }>();
    for (const [table, schema] of schemas) {
      for (const reference of schema.references) {
        const target = `${reference.table}.${reference.to}`;
        present.set(target, new Set());
        needed.set(target, { from: `${table}.${reference.from}`, values: new Set() });
      }
    }
    const json = (table: string, column: string, value: unknown) => {
      try {
        return JSON.parse(value as string) as unknown;
      } catch {
        throw damaged(`${column} ilegible en ${table}`);
      }
    };

    let sales = 0;
    for await (const [table, row] of source.rows()) {
      const schema = schemas.get(table);
      if (!schema) throw damaged(`tabla desconocida ${table}`);
      const columns = row && typeof row === 'object' ? Object.keys(row) : [];
      if (columns.length === 0) throw damaged(`fila vacía en ${table}`);
      const unknown = columns.find(column => !COLUMN_NAME.test(column) || !schema.known.has(column));
      if (unknown) throw damaged(`columna ${unknown} en ${table}`);
      const missing = schema.required.find(column => row[column] === null || row[column] === undefined);
      if (missing) throw damaged(`falta ${missing} en ${table}`);
      for (const [target, values] of present) {
        const [parent, column] = target.split('.');
        if (parent === table) values.add(row[column]);
      }
      for (const reference of schema.references) {
        const value = row[reference.from];
        if (value !== null && value !== undefined) needed.get(`${reference.table}.${reference.to}`)!.values.add(value);
      }
      if (table === 'sales') {
        json(table, 'data', row.data);
        sales += 1;
      } else if (table === 'snapshots') {
        json(table, 'payload', row.payload);
      } else if (table === 'exports') {
        const workdays = json(table, 'workdays', row.workdays);
        json(table, 'sent_sales', row.sent_sales);
        json(table, 'sent_reports', row.sent_reports);
        if (!Array.isArray(workdays)) throw damaged('jornada ilegible');
        for (const workday of workdays as WorkdayExport[]) owners.add(workday?.worker?.id);
      } else if (table === 'sale_edits') {
        for (const column of ['previous', 'current', 'stock_delta']) json(table, column, row[column]);
        if (row.stock_delta_milli !== null && row.stock_delta_milli !== undefined) json(table, 'stock_delta_milli', row.stock_delta_milli);
        owners.add(row.worker_id as string);
      } else if (table === 'credit_payments') {
        owners.add(row.worker_id as string);
      } else if (table === 'visits') {
        owners.add(row.worker_id as string);
      } else if (table === 'customers') {
        owners.add(row.created_by as string);
      }
    }
    for (const [target, { from, values }] of needed) {
      const missing = [...values].find(value => !present.get(target)!.has(value));
      if (missing !== undefined) throw damaged(`${from} = ${String(missing)} no está en ${target.split('.')[0]}`);
    }
    owners.delete('');
    owners.delete(undefined as unknown as string);
    owners.delete(null as unknown as string);
    return { sales, owners };
  }

  const credits = createCreditsApi({ db, writable, getCapabilities });

  /**
   * Presentaciones (caja…) del último inventario: código, base y unidades por caja. Solo cuentan las que
   * tienen una base conocida que no es presentación de otra (igual que `link` en PRODUCTS_WITH_STOCK).
   */
  const listPresentations = () => db.select<{ barcode: string; base_barcode: string; units: number }[]>(
    `SELECT s.barcode AS barcode, s.base_barcode AS base_barcode, s.units AS units
     FROM snapshot_products s JOIN snapshot_products b ON b.barcode = s.base_barcode
     WHERE s.base_barcode IS NOT NULL AND b.base_barcode IS NULL`);

  return {
    ...credits,
    listPresentations, exportBackup, streamBackup, restoreBackup, restoreFrom, isRestoreIncomplete,
    setAsideExportIds, advanceSales, listProducts, listSales, listSalesPage, getSale, saleByInvoice, createSale, voidSale,
    pendingWork, lastExport, unconfirmedExports, listExports, getExport, workerIdConflict, rememberWorkerId, closeWorkday, applyInventory, latestSnapshotId,
    listStores, allStoreNames, saveStore, listReports, countReports, saveReports,
    listReturnReports, pendingReturnReports, saveReturnReport, deleteReturnReport, salesByDayStore,
    listSalesForReturn, storeIdsOf, listReturnsForSales, applyReturnValidations,
    editSale, listSaleEdits, pendingSaleEdits, applySaleEditDecisions,
    getAgenda, saveAgenda, getCapabilities, pcDecimals, wasSaleSent: wasSent, saveCapabilities, listTaskDone, setTaskDone, listDeliveryResults, pendingDeliveryResults, saveDeliveryResult,
  };
}

const BATCH_ROWS = 200;
const BATCH_CHARS = 400_000;
/** Filas que se leen de una vez al hacer el respaldo. */
const PAGE_ROWS: Record<BackupTable, number> = {
  products: 500, sales: 200, snapshots: 5, exports: 20, customers: 500, visits: 1000, sale_edits: 500, credit_payments: 500,
  base_state: 100, set_aside: 1000, return_reports: 200, delivery_results: 500, agenda: 20, agenda_task_done: 1000,
};
const rowChars = (row: Record<string, unknown>) =>
  Object.values(row).reduce<number>((sum, value) => sum + String(value).length, 0);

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
    const chars = rowChars(row);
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

/** Comprueba que sea un respaldo del celular y de una versión que se conozca. */
function checkHeader(value: Partial<BackupHeader> | null | undefined, currentSchema: number): void {
  if (!value || typeof value !== 'object' || value.type !== 'mobile_backup') {
    throw new Error('El archivo no es un respaldo del celular de CashFlow.');
  }
  if (typeof value.schema_version !== 'number' || value.schema_version > currentSchema) {
    throw new Error('El respaldo es de una versión más nueva de la app. Actualiza la app primero.');
  }
}

/** Valida la forma del respaldo antes de tocar la base. */
export function parseMobileBackup(raw: unknown, currentSchema: number = MIGRATIONS.length): MobileBackup {
  const value = raw as Partial<MobileBackup> | null;
  checkHeader(value, currentSchema);
  for (const table of BACKUP_TABLES) {
    const rows = value![table];
    if (rows === undefined && OPTIONAL_BACKUP_TABLES.includes(table)) continue;
    if (!Array.isArray(rows)) throw new Error(`El respaldo está incompleto: falta ${table}.`);
  }
  return value as MobileBackup;
}
