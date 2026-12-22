import { formatCsvAmount, toCsv, type CsvCell } from './csv';
import { formatMoney } from './format';
import { addDays } from './workdaySync';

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
}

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
  if (preview.unattributed_count > 0) {
    const money = formatMoney(preview.unattributed_total, undefined, preview.currency_decimals);
    notices.push(`${preview.unattributed_count} ${preview.unattributed_count === 1 ? 'venta' : 'ventas'} del período por ${money} no tienen trabajador asignado (hechas en esta computadora, entregas o personas fuera del equipo): no entran en ninguna comisión.`);
  }
  return notices;
}

export const PAYROLL_HEADERS = [
  'Persona', 'Cargo', 'Sueldo base configurado', 'Período del sueldo', 'Sueldo del período', 'Ventas (cant.)', 'Ventas (total)',
  'Devoluciones', 'Base de comisión', 'Comisión %', 'Comisión', 'Total a pagar', 'Estado',
];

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
    money(line.total_pay), lineState(line),
  ]);
  const sum = (pick: (line: PayrollLine) => number) => preview.lines.reduce((total, line) => total + pick(line), 0);
  rows.push([
    'Total', '', '', '', money(sum(line => line.base_amount)), sum(line => line.sales_count), money(sum(line => line.sales_total)),
    money(sum(line => line.returns_total)), money(sum(line => line.commission_base)), '', money(sum(line => line.commission_amount)),
    money(sum(line => line.total_pay)), notices.length > 0 ? 'Parcial' : 'Final',
  ]);
  for (const notice of notices) rows.push(['Aviso', notice, '', '', '', '', '', '', '', '', '', '', '']);
  for (const line of preview.lines) rows.push([`Fórmula: ${line.name}`, line.formula, '', '', '', '', '', '', '', '', '', '', '']);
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
  'Comisión', 'Total a pagar', 'Cerrada', 'Pagada el', 'Nota de pago', 'Fórmula',
];

export function settlementsCsv(items: Settlement[]): string {
  const rows: CsvCell[][] = items.map(item => {
    const money = (value: number) => formatCsvAmount(value, item.currency_decimals);
    return [
      item.worker_name, item.period_start, item.period_end, money(item.base_amount), item.sales_count, money(item.sales_total),
      money(item.returns_total), item.receives_commission ? bpsToPercentText(item.commission_bps) : 'No recibe',
      money(item.commission_amount), money(item.total_pay), item.closed_at, item.paid_on ?? '', item.paid_note ?? '', item.formula,
    ];
  });
  return toCsv(SETTLEMENT_HEADERS, rows);
}
