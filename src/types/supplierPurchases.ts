import type { PresentationKind } from '../utils/presentations';

/** Facturas de compra a proveedores (contrato con el módulo `supplier_purchases` de Rust). */

export type PurchasePaymentStatus = 'paid' | 'pending';
export type PurchaseStatus = 'confirmed' | 'voided';

export interface SupplierPurchase {
  id: number;
  supplier_id: number;
  supplier_name: string;
  invoice_number: string | null;
  purchased_on: string;
  payment_status: PurchasePaymentStatus;
  due_on: string | null;
  total: number;
  notes: string | null;
  status: PurchaseStatus;
  debt_id: number | null;
  created_by: string;
  created_at: string;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  line_count: number;
}

/** Cómo se compró una parte de la línea (aditivo, migración 075). */
export interface PurchasePackLine {
  presentation_id: number;
  /** Nombre y unidades del MOMENTO de la compra (no cambian si luego editan la presentación). */
  presentation_name: string;
  packs: number;
  units_each: number;
  /** Costo de UNA caja. */
  pack_cost: number;
  /** `packs × pack_cost`, exacto. */
  line_total: number;
}

export interface SupplierPurchaseItem {
  id: number;
  variant_id: number;
  product_name: string;
  attributes: unknown;
  /** SIEMPRE en unidades. */
  quantity: number;
  /** Costo por unidad (informativo: un solo redondeo de `line_total / quantity`). */
  unit_cost: number;
  /** Importe exacto de la línea. */
  line_total: number;
  cost_before: number;
  cost_after: number;
  /** Vacío en compras por unidad y en las anteriores a 075 (puede faltar). */
  packs?: PurchasePackLine[];
  /** Unidades sueltas = `quantity − Σ packs × units_each`. */
  loose_units?: number;
}

export interface SupplierPurchaseDetail {
  purchase: SupplierPurchase;
  items: SupplierPurchaseItem[];
  already_registered: boolean;
}

export interface PurchaseLineDto {
  variant_id: number;
  /** Cantidad EN LA PRESENTACIÓN elegida (3 = tres cajas); sin `presentation_id`, unidades. */
  quantity: number;
  /** Costo POR PRESENTACIÓN (el de una caja); sin `presentation_id`, por unidad. */
  unit_cost: number;
  /** Nunca se mandan las unidades de la caja: el servidor las lee de la base. */
  presentation_id?: number;
}

export interface CreateSupplierPurchaseDto {
  idempotency_key: string;
  supplier_id: number;
  invoice_number?: string | null;
  purchased_on: string;
  payment_status: PurchasePaymentStatus;
  due_on?: string | null;
  notes?: string | null;
  lines: PurchaseLineDto[];
  created_by?: string;
}

export interface VoidSupplierPurchaseDto {
  reason: string;
  voided_by?: string;
}

export interface SupplierPurchaseFilterDto {
  supplier_id?: number;
  status?: PurchaseStatus;
  page?: number;
  page_size?: number;
}

/** Presentación en la que se puede comprar una variante (de mayor a menor número de unidades). */
export interface PackOption {
  presentation_id: number;
  name: string;
  kind: PresentationKind;
  units: number;
}

export interface PurchaseVariantOption {
  variant_id: number;
  product_name: string;
  attributes: unknown;
  sku: string | null;
  barcode: string | null;
  stock: number;
  cost: number;
  packs?: PackOption[];
}

export interface CatalogPack extends PackOption {
  /** Último costo de caja pagado a ESTE proveedor; `null` si nunca la compró (proponer cost × units). */
  last_pack_cost: number | null;
}

/** Producto vinculado a un proveedor (rejilla «Entrada por proveedor»). Tope 500 filas. */
export interface CatalogRow {
  variant_id: number;
  product_name: string;
  attributes: unknown;
  sku: string | null;
  barcode: string | null;
  stock: number;
  stock_min: number;
  cost: number;
  last_cost: number | null;
  supplier_sku: string | null;
  is_preferred: boolean;
  packs: CatalogPack[];
}
