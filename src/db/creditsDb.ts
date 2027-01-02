/**
 * Fiados y abonos del celular (esquema 8: `credit_payments`).
 * Se separa de `mobileDb.ts` para no mezclar con el resto: recibe lo mínimo de la base abierta.
 * El fiado vive en la venta (`sales.data.credit`); aquí solo se guardan los abonos y se calcula el saldo.
 */
import type { SaleDetail } from '../types';
import { newIdempotencyKey } from '../utils/debts';
import {
  buildCreditRows, carriedRows, creditPaymentError, paidAtFor, sortCreditRows, type CreditPaymentInput, type CreditPaymentRecord, type CreditRow,
} from '../utils/credits';
import { bogotaDate, type CarriedCredit } from '../utils/mobileWorkday';
import { getWorkerProfile } from '../utils/workerProfile';
import { NO_FIADO_NOTICE, type StoredCapabilities } from '../utils/pcCapabilities';
import { formatMoney } from '../utils/format';
import { storeKey } from '../utils/routeStores';

type SqlLike = {
  execute(query: string, values?: unknown[]): Promise<unknown>;
  select<T>(query: string, values?: unknown[]): Promise<T>;
};

interface PaymentRow {
  local_id: number; id: string; credit_id: string; sale_id: number; worker_id: string; amount: number;
  method: string; paid_at: string; note: string | null; created_at: string; sent_export_id: string | null;
}

const toPayment = (row: PaymentRow): CreditPaymentRecord => ({
  id: row.id,
  localId: row.local_id,
  creditId: row.credit_id,
  saleId: row.sale_id,
  workerId: row.worker_id,
  amount: row.amount,
  method: row.method === 'transfer' ? 'transfer' : 'cash',
  paidAt: row.paid_at,
  ...(row.note ? { note: row.note } : {}),
  createdAt: row.created_at,
  sentExportId: row.sent_export_id,
});

const toSale = (row: { id: number; data: string }): SaleDetail => ({ ...(JSON.parse(row.data) as SaleDetail), id: row.id });

/**
 * Ventas completadas con fiado (el filtro corre en SQLite con el índice parcial `sales_credit`: no se leen las demás).
 * Solo se traen los campos que usa `buildCreditRows` (estado, tienda, fecha y fiado), no la venta entera con sus renglones:
 * con 5.000 fiados es 6 MB menos que cruzar a JavaScript. Las filas resultantes son las mismas.
 */
const CREDIT_SALES = `SELECT id, json_object(
    'status', json_extract(data, '$.status'), 'store_id', json_extract(data, '$.store_id'),
    'created_at', json_extract(data, '$.created_at'), 'credit', json(json_extract(data, '$.credit'))) AS data
  FROM sales
  WHERE json_extract(data, '$.status') = 'completed' AND json_extract(data, '$.credit.amount') > 0`;

/** Tienda creada en el celular que ya volvió del PC con su número: id viejo → id del PC. */
export async function storeAliases(db: SqlLike): Promise<Map<string, string>> {
  const stores = await db.select<{ id: string; name: string; city: string | null }[]>(
    'SELECT id, name, city FROM customers WHERE is_active = 1',
  );
  const key = (row: { name: string; city: string | null }) => storeKey({ name: row.name, municipality: row.city ?? '' });
  const fromPc = new Map(stores.filter(row => !row.id.startsWith('store-')).map(row => [key(row), row.id]));
  return new Map(stores.flatMap(row => {
    const id = row.id.startsWith('store-') ? fromPc.get(key(row)) : undefined;
    return id ? [[row.id, id] as const] : [];
  }));
}

export function createCreditsApi(deps: {
  db: SqlLike;
  /** Escrituras en serie y sin restauración a medias (la de `openMobileDb`). */
  writable: <T>(operation: () => Promise<T>) => Promise<T>;
  getCapabilities: () => Promise<StoredCapabilities>;
}) {
  const { db, writable, getCapabilities } = deps;

  async function listCreditPayments(creditId?: string): Promise<CreditPaymentRecord[]> {
    const rows = creditId === undefined
      ? await db.select<PaymentRow[]>('SELECT * FROM credit_payments ORDER BY local_id')
      : await db.select<PaymentRow[]>('SELECT * FROM credit_payments WHERE credit_id = $1 ORDER BY local_id', [creditId]);
    return rows.map(toPayment);
  }

  /** Ajustes del último inventario recibido del PC (`credit_adjustments`). */
  async function pcAdjustments(): Promise<Map<string, number>> {
    const [row] = await db.select<{ list: string | null }[]>(
      "SELECT json_extract(payload, '$.credit_adjustments') AS list FROM snapshots ORDER BY id DESC LIMIT 1",
    );
    const list: unknown = row?.list ? JSON.parse(row.list) : [];
    return new Map((Array.isArray(list) ? list : [])
      .filter(item => typeof item?.credit_id === 'string' && Number.isSafeInteger(item.amount))
      .map(item => [item.credit_id as string, item.amount as number]));
  }

  /** Fiados de la ruta que el último inventario trae para este vendedor (los PC anteriores no lo envían). */
  async function carriedCredits(): Promise<CarriedCredit[]> {
    const [row] = await db.select<{ list: string | null }[]>(
      "SELECT json_extract(payload, '$.carried_credits') AS list FROM snapshots ORDER BY id DESC LIMIT 1",
    );
    const list: unknown = row?.list ? JSON.parse(row.list) : [];
    const workerId = getWorkerProfile().id;
    return (Array.isArray(list) ? list : []).filter((item): item is CarriedCredit =>
      item?.worker_id === workerId && typeof item.credit_id === 'string'
      && Number.isSafeInteger(item.amount) && item.amount > 0 && Array.isArray(item.payment_ids));
  }

  /** Todos los fiados con su saldo (abonos locales: enviados o no). */
  async function listCredits(now: Date = new Date()): Promise<CreditRow[]> {
    const sales = (await db.select<{ id: number; data: string }[]>(`${CREDIT_SALES} ORDER BY id DESC`)).map(toSale);
    const sent = await db.select<{ sale_id: number }[]>(
      'SELECT sale_id FROM sent_sales WHERE sale_id IN (SELECT value FROM json_each($1))',
      [JSON.stringify(sales.map(sale => sale.id))],
    );
    const payments = await listCreditPayments();
    const own = buildCreditRows(sales, payments, bogotaDate(now), new Set(sent.map(row => row.sale_id)), await pcAdjustments());
    const carried = carriedRows(await carriedCredits(), payments, bogotaDate(now), new Set(own.map(row => row.creditId)));
    const rows = carried.length > 0 ? sortCreditRows([...own, ...carried]) : own;
    const aliases = await storeAliases(db);
    return rows.map(row => (row.storeId && aliases.has(row.storeId) ? { ...row, storeId: aliases.get(row.storeId)! } : row));
  }

  /**
   * Registra un abono. Valida con el saldo ACTUAL (leído dentro de la cola de escrituras): dos toques
   * seguidos no pueden pasarse del saldo. Sin la capacidad `fiados` del PC no se registra nada.
   */
  const registerCreditPayment = (input: CreditPaymentInput, workerId: string, now: Date = new Date()) =>
    writable(async (): Promise<CreditPaymentRecord> => {
      if (!(await getCapabilities()).capabilities.fiados) throw new Error(NO_FIADO_NOTICE);
      const row = (await listCredits(now)).find(credit => credit.creditId === input.creditId);
      if (!row) throw new Error('No se encontró ese fiado.');
      if ((await db.select<unknown[]>("SELECT 1 FROM set_aside WHERE kind = 'sale' AND ref = $1", [row.saleId])).length > 0) {
        throw new Error('Este fiado es de la base anterior del PC: anota el abono en el PC.');
      }
      const error = creditPaymentError(input, row, bogotaDate(now));
      if (error) throw new Error(error);
      const record: CreditPaymentRecord = {
        id: newIdempotencyKey(),
        creditId: row.creditId,
        saleId: row.saleId,
        workerId,
        amount: input.amount,
        method: input.method ?? 'cash',
        paidAt: paidAtFor(input.date, now),
        ...(input.note?.trim() ? { note: input.note.trim() } : {}),
        createdAt: now.toISOString(),
        sentExportId: null,
      };
      await db.execute(
        `INSERT INTO credit_payments (id, credit_id, sale_id, worker_id, amount, method, paid_at, note, created_at)
         VALUES ($1, $2, $3, $4, $5, $9, $6, $7, $8)`,
        [record.id, record.creditId, record.saleId, record.workerId, record.amount, record.paidAt, record.note ?? null, record.createdAt, record.method],
      );
      const [saved] = await db.select<PaymentRow[]>('SELECT * FROM credit_payments WHERE id = $1', [record.id]);
      return toPayment(saved);
    });

  /**
   * Abonos que pueden viajar ahora: sin enviar, con `fiados` encendido y de un fiado que el PC ya conoce
   * (su venta ya se envió) o que sale en esta misma tanda (`exportingSales`). Los demás esperan, sin perderse.
   */
  async function exportablePayments(exportingSales: readonly SaleDetail[]): Promise<CreditPaymentRecord[]> {
    if (!(await getCapabilities()).capabilities.fiados) return [];
    const pending = (await db.select<PaymentRow[]>(
      `SELECT * FROM credit_payments WHERE sent_export_id IS NULL
         AND id NOT IN (SELECT ref FROM set_aside WHERE kind = 'payment')
         AND sale_id NOT IN (SELECT ref FROM set_aside WHERE kind = 'sale') ORDER BY local_id`,
    )).map(toPayment);
    if (pending.length === 0) return [];
    const salesById = new Map<number, SaleDetail>();
    const sent = new Set((await db.select<{ sale_id: number }[]>(
      'SELECT sale_id FROM sent_sales WHERE sale_id IN (SELECT value FROM json_each($1))',
      [JSON.stringify([...new Set(pending.map(payment => payment.saleId))])],
    )).map(row => row.sale_id));
    for (const sale of exportingSales) salesById.set(sale.id, sale);
    const stored = await db.select<{ id: number; data: string }[]>(
      'SELECT id, data FROM sales WHERE id IN (SELECT value FROM json_each($1))',
      [JSON.stringify([...new Set(pending.map(payment => payment.saleId))])],
    );
    for (const row of stored) if (!salesById.has(row.id)) salesById.set(row.id, toSale(row));
    return pending.filter(payment => {
      // Fiado heredado (no hay venta en este celular): el PC ya lo conoce.
      if (payment.saleId === 0) return true;
      const sale = salesById.get(payment.saleId);
      // El fiado debe seguir siendo ese (una edición pudo cambiarlo) y la venta estar completada.
      if (!sale || sale.status !== 'completed' || sale.credit?.id !== payment.creditId) return false;
      return sent.has(payment.saleId) || exportingSales.some(item => item.id === payment.saleId);
    });
  }

  /** Liga los abonos a la jornada que los lleva (idempotente: solo los que siguen sin enviar). */
  async function markPaymentsSent(ids: readonly string[], exportId: string): Promise<void> {
    if (ids.length === 0) return;
    await db.execute(
      'UPDATE credit_payments SET sent_export_id = $1 WHERE id IN (SELECT value FROM json_each($2)) AND sent_export_id IS NULL',
      [exportId, JSON.stringify(ids)],
    );
  }

  /**
   * El abono de una entrega que se cobra al entregar. Va dentro de la escritura del resultado.
   * Si el fiado no es de este celular (vendió otra persona) no hace nada: la oficina ve lo cobrado.
   */
  async function setDeliveryPayment(result: {
    id: string; workerId: string; saleId: string; entryDay: string; status: 'delivered' | 'not_delivered';
    collected?: number; creditId?: string; at: string;
  }): Promise<void> {
    const collected = result.status === 'delivered' ? result.collected ?? 0 : 0;
    // Cuenta lo de esta misma visita (venta y día) y lo de una entrega completa anterior (rechazada y vuelta a
    // marcar otro día): es la misma plata. El cobro de una parcial anterior es otra.
    const previous = await db.select<{ amount: number; sent: number; paid_at: string }[]>(
      `SELECT amount, sent_export_id IS NOT NULL AS sent, paid_at FROM credit_payments
       WHERE id = $1 OR id IN (SELECT id FROM delivery_results
         WHERE sale_id = $2 AND (entry_day = $3 OR (status = 'delivered' AND COALESCE(partial, 0) = 0)))`,
      [result.id, result.saleId, result.entryDay],
    );
    const total = (sent: boolean) => previous.filter(p => !!p.sent === sent).reduce((sum, p) => sum + p.amount, 0);
    // Lo enviado no se puede rebajar desde aquí: que no parezca corregido sin estarlo.
    if (collected > 0 && collected < total(true)) {
      throw new Error(`Ya se envió un cobro de ${formatMoney(total(true))}. Para corregirlo, la oficina anula el abono en el PC.`);
    }
    // Lo ya enviado al PC no se vuelve a abonar («Marcar de nuevo»).
    const amount = collected - total(true);
    const row = amount > 0 ? (await listCredits()).find(credit => credit.creditId === result.creditId) : undefined;
    // Se valida antes de borrar: si la cifra está mal, el abono anterior se queda.
    const available = (row?.balance ?? 0) + total(false);
    if (row && amount > available) {
      throw new Error(available <= 0
        ? 'Ese pedido ya está pagado: deja el monto cobrado vacío.'
        : `Lo cobrado no puede ser mayor que lo que falta por pagar (${formatMoney(available)}).`);
    }
    await db.execute(
      `DELETE FROM credit_payments WHERE sent_export_id IS NULL
       AND (id = $1 OR id IN (SELECT id FROM delivery_results
         WHERE sale_id = $2 AND (entry_day = $3 OR (status = 'delivered' AND COALESCE(partial, 0) = 0))))`,
      [result.id, result.saleId, result.entryDay],
    );
    if (!row) return;
    await db.execute(
      `INSERT INTO credit_payments (id, credit_id, sale_id, worker_id, amount, method, paid_at, note, created_at)
       VALUES ($1, $2, $3, $4, $5, 'cash', $6, 'Cobro al entregar', $7)`,
      // Corregir al otro día no mueve la plata de fecha: conserva cuándo se cobró.
      [result.id, row.creditId, row.saleId, result.workerId, amount, previous.find(p => !p.sent)?.paid_at ?? result.at, result.at],
    );
  }

  return { setDeliveryPayment, listCredits, listCreditPayments, registerCreditPayment, exportablePayments, markPaymentsSent };
}
