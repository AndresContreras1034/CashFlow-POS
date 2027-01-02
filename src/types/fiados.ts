export type FiadoStatus = 'open' | 'overdue' | 'paid' | 'voided';

export interface FiadoRow {
  id: number;
  origin: 'pc' | 'movil';
  customer_id: number | null;
  customer_name: string | null;
  customer_address: string | null;
  store_name: string;
  worker_id: string | null;
  worker_name: string | null;
  credit_date: string;
  due_date: string | null;
  total: number;
  paid: number;
  /** Se cobra al entregar y aún no se ha entregado: todavía no se le cobra a la tienda. */
  awaiting_delivery?: boolean;
  /** Devoluciones que ya bajaron la deuda (centésimas). */
  returned?: number;
  balance: number;
  last_payment_at: string | null;
  payments_count: number;
  status: FiadoStatus;
  days_old: number;
  days_overdue: number;
  note: string | null;
}

export interface FiadoPayment {
  id: number;
  fiado_id: number;
  origin: 'pc' | 'movil';
  amount: number;
  method: 'cash' | 'transfer' | 'card';
  paid_at: string;
  received_by: string | null;
  note: string | null;
  status: 'active' | 'voided';
  voided_at: string | null;
  void_reason: string | null;
  created_by: string;
}

export type FiadoDetail = FiadoRow & { payments: FiadoPayment[]; void_reason: string | null };

export interface FiadoFilter {
  today: string;
  /** `pending` = con saldo (abiertos y vencidos). */
  status?: 'pending' | FiadoStatus;
  search?: string;
  worker_id?: string;
  customer_id?: number;
}

/** Totales sobre TODOS los fiados con saldo (la lista se corta en 2.000, estos no). Importes en centésimas. */
export interface FiadoTotals {
  balance: number;
  overdue_balance: number;
  overdue_count: number;
  open_count: number;
}

export interface FiadoList {
  data: FiadoRow[];
  workers: { id: string; name: string }[];
  truncated: boolean;
}

export interface CreateFiadoInput {
  customer_id: number;
  amount: number;
  credit_date: string;
  due_date?: string;
  worker_id?: string;
  note?: string;
  performed_by?: string;
}

export interface FiadoPaymentInput {
  amount: number;
  method: 'cash' | 'transfer' | 'card';
  note?: string;
  performed_by?: string;
  /** Una por orden: un reintento con la misma clave no cobra dos veces. */
  idempotency_key: string;
}

export interface CustomerPaymentAllocation {
  fiado_id: number;
  credit_date: string;
  balance_before: number;
  applied: number;
  balance_after: number;
  payment_id: number | null;
}

/** Cómo se reparte (o se repartió) un abono del cliente: del fiado más viejo al más nuevo. */
export interface CustomerPaymentPlan {
  customer_id: number;
  customer_name: string;
  total_balance: number;
  amount: number;
  allocations: CustomerPaymentAllocation[];
  balance_after: number;
  applied: boolean;
}

export interface RejectedFiadoImport {
  id: number;
  kind: string;
  item_id: string;
  worker_name: string | null;
  reason: string;
  received_at: string;
}
