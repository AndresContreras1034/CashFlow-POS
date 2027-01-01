import { formatCsvAmount, toCsv, type CsvCell } from './csv';
import { formatMoney } from './format';
import { addDays } from './workdaySync';
import { cashNotice, type WorkdayCashRow } from './workdayCash';

export type PeriodKind = 'weekly' | 'biweekly' | 'monthly';
export type ProrationMethod = 'commercial' | 'calendar';

export const PRORATION_METHOD_LABELS: Record<ProrationMethod, string> = {
  commercial: 'Días comerciales fijos',
  calendar: 'Días reales del calendario',
};

/** Días configurados por tipo de período (método «comerciales»). */
export interface ProrationConfig {
  method: ProrationMethod;
  weekly: number;
  biweekly: number;
  monthly: number;
}

export const PERIOD_LABELS: Record<PeriodKind, string> = {
  weekly: 'Semanal', biweekly: 'Quincenal', monthly: 'Mensual',
};

export interface PayrollSettings {
  period_kind: PeriodKind;
  default_commission_bps: number;
  proration_method: ProrationMethod;
  days_weekly: number;
  days_biweekly: number;
  days_monthly: number;
  /** Ciclo de corte (NOM-6). Los campos que no corresponden al modo vienen en `null`. */
  cycle_mode: CycleMode;
  cycle_days: number | null;
  cycle_anchor: string | null;
  cycle_pay_day: number | null;
}

export type CycleMode = 'calendar' | 'every_n_days' | 'pay_day';

export const CYCLE_MODE_LABELS: Record<CycleMode, string> = {
  calendar: 'Calendario (semana, quincena o mes)',
  every_n_days: 'Cada N días desde una fecha de inicio',
  pay_day: 'Un día de pago fijo cada mes',
};

/** Lo que espera `save_payroll_cycle`. */
export interface PayrollCycleDto {
  mode: CycleMode;
  days: number | null;
  anchor: string | null;
  pay_day: number | null;
}

/** Misma validación que `CycleConfig::validate` de Rust (mensajes iguales). La palabra final la tiene el backend. */
export function buildCycleDto(
  mode: CycleMode, daysText: string, anchor: string, payDayText: string,
): { dto: PayrollCycleDto; error: null } | { dto: null; error: string } {
  if (mode === 'calendar') return { dto: { mode, days: null, anchor: null, pay_day: null }, error: null };
  if (mode === 'every_n_days') {
    const days = /^\d{1,2}$/.test(daysText.trim()) ? Number(daysText) : NaN;
    if (!(days >= 1 && days <= 31)) return { dto: null, error: 'Los días del ciclo deben estar entre 1 y 31' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(anchor)) return { dto: null, error: 'Falta la fecha de inicio (ancla) del ciclo cada N días' };
    const year = Number(anchor.slice(0, 4));
    if (year < 2000 || year > 2100) return { dto: null, error: 'La fecha de inicio (ancla) del ciclo debe estar entre los años 2000 y 2100' };
    return { dto: { mode, days, anchor, pay_day: null }, error: null };
  }
  const payDay = /^\d{1,2}$/.test(payDayText.trim()) ? Number(payDayText) : NaN;
  if (!(payDay >= 1 && payDay <= 28)) return { dto: null, error: 'El día de pago debe estar entre 1 y 28 (así existe todos los meses)' };
  return { dto: { mode, days: null, anchor: null, pay_day: payDay }, error: null };
}

/** Aviso de pago próximo (`get_payroll_due_notice`). `null` del backend = sin aviso. */
export interface PayrollDueNotice {
  pay_date: string;
  days_left: number;
  cycle_start: string;
  cycle_end: string;
  people_unsettled: number;
}

export function dueNoticeText(notice: PayrollDueNotice): string {
  const when = notice.days_left === 0 ? 'Hoy es el día de pago' : notice.days_left === 1 ? 'Mañana es el día de pago' : `Faltan ${notice.days_left} días para el pago`;
  const people = notice.people_unsettled === 0
    ? 'todas las liquidaciones del ciclo están cerradas'
    : `${notice.people_unsettled} ${notice.people_unsettled === 1 ? 'persona sin liquidar' : 'personas sin liquidar'} en el ciclo`;
  return `${when} (${notice.pay_date}): ${people}.`;
}

/** Texto fijo de la comisión sobre fiado; el importe ya formateado lo pone quien llama. */
export const commissionOnCreditText = (formatted: string): string =>
  `de la comisión, ${formatted} corresponde a fiado pendiente (se paga sobre lo vendido; el negocio absorbe el fiado impago)`;

/** Resultado de probar el prorrateo con un sueldo de ejemplo. */
export interface ProrationPreview {
  period_start: string;
  period_end: string;
  proration_num: number;
  proration_den: number;
  amount: number;
  currency_decimals: number;
}

export interface PayrollProfile {
  worker_id: string;
  name: string;
  role: string;
  is_active: boolean;
  base_salary: number;
  salary_period: PeriodKind;
  receives_commission: boolean;
  commission_bps: number | null;
  /** Reserva para anticipos en puntos básicos del total a pagar (0 = sin reserva). */
  advance_reserve_bps: number;
}

/** Ajuste por la edición de una venta de un período ya liquidado (P4b). Importes en centésimas, con signo. */
export interface EditAdjustment {
  id: number;
  sale_id: number;
  /** Factura/número de la venta del celular, para referenciarla. */
  invoice: string | null;
  /** Última edición que compone el ajuste (id del celular) y su revisión. */
  edit_id: string;
  /** `return_void`: repone una devolución anulada cuyo período ya se había liquidado. Sin dato = edición. */
  kind?: 'edit' | 'return_void' | 'sale_void';
  return_id?: number | null;
  revision: number;
  delta: number;
  /** Día en que se registró el ajuste. */
  applied_on: string;
  /** `false`: la venta ya no está completada (anulada); no suma ni resta. */
  counted: boolean;
}

export interface Settlement {
  id: number;
  worker_id: string;
  worker_name: string;
  period_kind: PeriodKind;
  period_start: string;
  period_end: string;
  currency_decimals: number;
  base_salary: number;
  salary_period: PeriodKind;
  proration_num: number;
  proration_den: number;
  base_amount: number;
  sales_count: number;
  sales_total: number;
  returns_total: number;
  commission_base: number;
  receives_commission: boolean;
  commission_bps: number;
  commission_amount: number;
  total_pay: number;
  formula: string;
  warnings: string[];
  /** Configuración del prorrateo usada al cerrar (no cambia después). */
  proration_method: ProrationMethod;
  proration_config: ProrationConfig;
  closed_by: string | null;
  closed_at: string;
  paid_on: string | null;
  paid_note: string | null;
  /** Ajustes por ediciones de ventas de períodos cerrados incluidos en la base (ya sumados a `commission_base`). */
  edit_adjustments_total: number;
  edit_adjustments: Partial<EditAdjustment>[];
  cycle_mode: CycleMode;
  /** Parte de la comisión que corresponde a fiado pendiente (foto; el negocio absorbe el impago). */
  commission_on_credit: number;
  advance_reserve_bps: number;
  advance_reserve: number;
}

export interface PayrollLine {
  worker_id: string;
  name: string;
  role: string;
  is_active: boolean;
  configured: boolean;
  base_salary: number;
  salary_period: PeriodKind;
  proration_num: number;
  proration_den: number;
  proration_method: ProrationMethod;
  base_amount: number;
  sales_count: number;
  sales_total: number;
  returns_total: number;
  commission_base: number;
  receives_commission: boolean;
  commission_bps: number;
  own_commission: boolean;
  commission_amount: number;
  total_pay: number;
  pending_workdays: number;
  /** Suma con signo de los ajustes por ediciones de períodos ya liquidados que entran en la base (P4b). */
  edit_adjustments_total: number;
  edit_adjustments: EditAdjustment[];
  /** Informativo: fiado todavía por cobrar de las ventas del período (la comisión incluye lo fiado). */
  credit_pending: number;
  /** Parte de `commission_amount` que corresponde al fiado pendiente (no se descuenta). */
  commission_on_credit: number;
  advance_reserve_bps: number;
  advance_reserve: number;
  net_to_pay_now: number;
  formula: string;
  settlement: Settlement | null;
}

export interface PayrollPreview {
  period_kind: PeriodKind;
  period_start: string;
  period_end: string;
  today: string;
  in_progress: boolean;
  currency_decimals: number;
  default_commission_bps: number;
  cycle_mode: CycleMode;
  overlap_warnings: string[];
  proration: ProrationConfig;
  /** Ventas completadas del período que no se atribuyen a nadie del equipo (no entran en ninguna comisión). */
  unattributed_count: number;
  unattributed_total: number;
  lines: PayrollLine[];
}

export interface CloseResult {
  period_start: string;
  period_end: string;
  created: Settlement[];
  already_closed: string[];
  not_configured: string[];
}

/** `150` → «1,5». Hasta dos decimales, sin ceros de más. */
export function bpsToPercentText(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = bps % 100;
  if (frac === 0) return String(whole);
  if (frac % 10 === 0) return `${whole},${frac / 10}`;
  return `${whole},${String(frac).padStart(2, '0')}`;
}

/** «1,5» o «1.5» → 150 puntos básicos. `null` si no es un porcentaje de 0 a 100 con hasta dos decimales. */
export function parsePercentToBps(raw: string): number | null {
  const text = raw.trim().replace(',', '.').replace(/\s*%$/, '');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return bps >= 0 && bps <= 10_000 ? bps : null;
}

const shortDate = (date: string): string => `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`;

export const payrollPeriodLabel = (start: string, end: string): string => `${shortDate(start)} al ${shortDate(end)}`;

/** Un día del período anterior / siguiente al mostrado. */
export const dayBefore = (preview: Pick<PayrollPreview, 'period_start'>): string => addDays(preview.period_start, -1);
export const dayAfter = (preview: Pick<PayrollPreview, 'period_end'>): string => addDays(preview.period_end, 1);

/**
 * Avisos de datos parciales: una cifra incompleta no debe parecer final.
 * `missing`: días por importar de cada persona dentro del período.
 */
export function payrollNotices(preview: PayrollPreview, missing: Record<string, string[]>): string[] {
  const notices: string[] = [];
  if (preview.in_progress) {
    notices.push('El período sigue en curso: las ventas llegan hasta hoy y la cifra todavía no es final. No se puede cerrar la liquidación hasta que termine.');
  }
  for (const line of preview.lines) {
    if (line.settlement) continue;
    if (line.pending_workdays > 0) {
      notices.push(`${line.name}: ${line.pending_workdays} ${line.pending_workdays === 1 ? 'jornada tiene' : 'jornadas tienen'} ventas por resolver; su total de ventas puede estar incompleto.`);
    }
    const days = missing[line.worker_id] ?? [];
    if (days.length > 0) {
      const list = days.slice(0, 6).map(day => `${day.slice(8, 10)}/${day.slice(5, 7)}`).join(', ');
      notices.push(`${line.name}: faltan ${days.length} ${days.length === 1 ? 'jornada' : 'jornadas'} por importar (${list}${days.length > 6 ? '…' : ''}). La cifra es parcial.`);
    }
  }
  for (const line of preview.lines) {
    if (line.settlement) continue;
    const skipped = line.edit_adjustments.filter(item => !item.counted);
    if (skipped.length > 0) {
      notices.push(`${line.name}: ${skipped.length} ${skipped.length === 1 ? 'ajuste no cuenta' : 'ajustes no cuentan'} porque la venta fue anulada.`);
    }
    if (!line.receives_commission && line.edit_adjustments.length > 0) {
      notices.push(`${line.name}: tiene ajustes por edición pendientes, pero no recibe comisión: no se aplican.`);
    }
    if (line.edit_adjustments_total < 0 && line.sales_total - line.returns_total + line.edit_adjustments_total < 0) {
      notices.push(`${line.name}: los ajustes por edición dejarían la base de comisión por debajo de 0; la base se queda en 0 y la parte que sobra no se descuenta.`);
    }
  }
  if (preview.unattributed_count > 0) {
    const money = formatMoney(preview.unattributed_total, undefined, preview.currency_decimals);
    notices.push(`${preview.unattributed_count} ${preview.unattributed_count === 1 ? 'venta' : 'ventas'} del período por ${money} no tienen trabajador asignado (hechas en esta computadora, entregas o personas fuera del equipo): no entran en ninguna comisión.`);
  }
  return notices;
}

/** Lo que se comprueba justo antes de cerrar: `null` = no se pudo consultar (no se da por bueno). */
export interface CloseChecks {
  /** Ediciones de ventas todavía abiertas (en revisión o sin venta). */
  openEdits: number | null;
  /** Informes de devolución del vendedor por validar. */
  pendingReturnReports: number | null;
  /** Caja de los turnos del período; `null` si no se pudo leer. */
  cash: WorkdayCashRow[] | null;
}

/**
 * Avisos antes de «Cerrar liquidación». NO bloquean: el dueño decide con la confirmación.
 * Vacío = no hay nada que advertir.
 */
export function closeWarnings(checks: CloseChecks): string[] {
  const warnings: string[] = [];
  const { openEdits, pendingReturnReports, cash } = checks;
  if (openEdits === null) warnings.push('No se pudo comprobar si hay ediciones de ventas abiertas.');
  else if (openEdits > 0) {
    warnings.push(`Hay ${openEdits} ${openEdits === 1 ? 'edición de venta abierta' : 'ediciones de ventas abiertas'}: pueden cambiar la comisión.`);
  }
  if (pendingReturnReports === null) warnings.push('No se pudo comprobar si hay informes de devolución por validar.');
  else if (pendingReturnReports > 0) {
    warnings.push(`Hay ${pendingReturnReports} ${pendingReturnReports === 1 ? 'informe de devolución' : 'informes de devolución'} por validar: pueden cambiar las ventas del período.`);
  }
  if (cash === null) warnings.push('No se pudo comprobar la caja del período.');
  else {
    const notice = cashNotice(cash);
    if (notice) warnings.push(`${notice} Revísalo antes de pagar.`);
  }
  return warnings;
}

export const PAYROLL_HEADERS = [
  'Persona', 'Cargo', 'Sueldo base configurado', 'Período del sueldo', 'Sueldo del período', 'Ventas (cant.)', 'Ventas (total)',
  'Devoluciones', 'Base de comisión', 'Comisión %', 'Comisión', 'Total a pagar', 'Estado',
  'Ajustes de períodos liquidados', 'Fiado pendiente (informativo)', 'Reserva para anticipos', 'A pagar ahora',
];

const signed = (value: number, money: (v: number) => string) => (value > 0 ? `+${money(value)}` : money(value));

/** Referencia corta de un ajuste: la edición, o la devolución anulada que se repone. */
export function adjustmentReference(item: EditAdjustment, editChars?: number): string {
  if (item.kind === 'return_void') return `devolución #${item.return_id ?? '?'} anulada`;
  if (item.kind === 'sale_void') return 'venta anulada después de pagada';
  return `edición ${editChars ? item.edit_id.slice(0, editChars) : item.edit_id} rev. ${item.revision}`;
}

/** Texto de un ajuste con su venta y edición de referencia (para el CSV y el PDF). */
export function adjustmentText(item: EditAdjustment, money: (value: number) => string): string {
  const sale = item.invoice ? `${item.invoice} (venta #${item.sale_id})` : `venta #${item.sale_id}`;
  const title = item.kind === 'return_void' ? 'Ajuste por devolución anulada'
    : item.kind === 'sale_void' ? 'Ajuste por venta anulada' : 'Ajuste por edición';
  return `${title}: ${sale}, ${adjustmentReference(item)}, registrada ${item.applied_on}: ${signed(item.delta, money)}${item.counted ? '' : ' (venta anulada: no cuenta)'}`;
}

export function lineState(line: PayrollLine): string {
  if (line.settlement?.paid_on) return `Pagada ${shortDate(line.settlement.paid_on)}`;
  if (line.settlement) return 'Liquidación cerrada';
  if (!line.configured) return 'Sin sueldo ni comisión configurados';
  return 'Sin cerrar';
}

export interface PayrollCsv { filename: string; headers: string[]; rows: CsvCell[][] }

export function payrollCsvReport(preview: PayrollPreview, notices: string[]): PayrollCsv {
  const money = (value: number) => formatCsvAmount(value, preview.currency_decimals);
  const rows: CsvCell[][] = preview.lines.map(line => [
    line.name, line.role, money(line.base_salary), PERIOD_LABELS[line.salary_period], money(line.base_amount),
    line.sales_count, money(line.sales_total), money(line.returns_total), money(line.commission_base),
    line.receives_commission ? bpsToPercentText(line.commission_bps) : 'No recibe', money(line.commission_amount),
    money(line.total_pay), lineState(line), money(line.edit_adjustments_total), money(line.credit_pending), money(line.advance_reserve), money(line.net_to_pay_now),
  ]);
  const sum = (pick: (line: PayrollLine) => number) => preview.lines.reduce((total, line) => total + pick(line), 0);
  rows.push([
    'Total', '', '', '', money(sum(line => line.base_amount)), sum(line => line.sales_count), money(sum(line => line.sales_total)),
    money(sum(line => line.returns_total)), money(sum(line => line.commission_base)), '', money(sum(line => line.commission_amount)),
    money(sum(line => line.total_pay)), notices.length > 0 ? 'Parcial' : 'Final',
    money(sum(line => line.edit_adjustments_total)), money(sum(line => line.credit_pending)),
    money(sum(line => line.advance_reserve)), money(sum(line => line.net_to_pay_now)),
  ]);
  const blank = (label: string, text: string): CsvCell[] => [label, text, '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''];
  for (const notice of notices) rows.push(blank('Aviso', notice));
  for (const line of preview.lines) rows.push(blank(`Fórmula: ${line.name}`, line.formula));
  for (const line of preview.lines) {
    for (const item of line.edit_adjustments) rows.push(blank(`Ajuste: ${line.name}`, adjustmentText(item, money)));
  }
  return {
    filename: `pago-personal-${preview.period_start}-al-${preview.period_end}.csv`,
    headers: PAYROLL_HEADERS,
    rows,
  };
}

export const payrollCsv = (preview: PayrollPreview, notices: string[]): string => {
  const report = payrollCsvReport(preview, notices);
  return toCsv(report.headers, report.rows);
};

export const SETTLEMENT_HEADERS = [
  'Persona', 'Desde', 'Hasta', 'Sueldo del período', 'Ventas (cant.)', 'Ventas (total)', 'Devoluciones', 'Comisión %',
  'Comisión', 'Total a pagar', 'Cerrada', 'Pagada el', 'Nota de pago', 'Fórmula', 'Ajustes de períodos liquidados', 'Reserva para anticipos', 'A pagar ahora',
];

export function settlementsCsv(items: Settlement[]): string {
  const rows: CsvCell[][] = items.map(item => {
    const money = (value: number) => formatCsvAmount(value, item.currency_decimals);
    return [
      item.worker_name, item.period_start, item.period_end, money(item.base_amount), item.sales_count, money(item.sales_total),
      money(item.returns_total), item.receives_commission ? bpsToPercentText(item.commission_bps) : 'No recibe',
      money(item.commission_amount), money(item.total_pay), item.closed_at, item.paid_on ?? '', item.paid_note ?? '', item.formula, money(item.edit_adjustments_total ?? 0),
      money(item.advance_reserve), money(item.total_pay - item.advance_reserve),
    ];
  });
  return toCsv(SETTLEMENT_HEADERS, rows);
}
