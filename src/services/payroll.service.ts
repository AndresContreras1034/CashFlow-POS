import { invoke } from '@tauri-apps/api/core';
import type { WorkdayExport } from '../types/workforce';
import { addDays } from '../utils/workdaySync';
import type {
  PayrollCycleDto, PayrollDueNotice, PayrollPreview, PayrollProfile, PayrollSettings, PeriodKind, Settlement, CloseResult, ProrationPreview,
} from '../utils/payroll';

export const getPayrollSettings = (): Promise<PayrollSettings> => invoke('get_payroll_settings');

/** Solo las reglas generales: el ciclo se guarda aparte con `savePayrollCycle`. */
export const savePayrollSettings = (dto: Omit<PayrollSettings, 'cycle_mode' | 'cycle_days' | 'cycle_anchor' | 'cycle_pay_day'>): Promise<PayrollSettings> =>
  invoke('save_payroll_settings', { dto });

export const savePayrollCycle = (dto: PayrollCycleDto): Promise<PayrollSettings> =>
  invoke('save_payroll_cycle', { dto });

/** `null`: sin aviso (ciclo calendario o faltan más de 5 días). */
export const getPayrollDueNotice = (): Promise<PayrollDueNotice | null> => invoke('get_payroll_due_notice');

/** Reserva para anticipos en puntos básicos (0–10000). */
export const savePayrollAdvanceReserve = (workerId: string, advanceReserveBps: number): Promise<PayrollProfile> =>
  invoke('save_payroll_advance_reserve', { workerId, advanceReserveBps });

/** Prueba el prorrateo con un sueldo de ejemplo y los valores que se están editando (no guarda nada). */
export const previewPayrollProration = (args: {
  salary: number; salaryPeriod: PeriodKind; payKind: PeriodKind; method: PayrollSettings['proration_method'];
  daysWeekly: number; daysBiweekly: number; daysMonthly: number; on: string;
}): Promise<ProrationPreview> => invoke('preview_payroll_proration', {
  salary: args.salary, salaryPeriod: args.salaryPeriod, payKind: args.payKind, method: args.method,
  daysWeekly: args.daysWeekly, daysBiweekly: args.daysBiweekly, daysMonthly: args.daysMonthly, on: args.on,
});

export const listPayrollProfiles = (): Promise<PayrollProfile[]> => invoke('list_payroll_profiles');

export const savePayrollProfile = (dto: {
  worker_id: string; base_salary: number; salary_period: PeriodKind;
  receives_commission: boolean; commission_bps: number | null;
}): Promise<PayrollProfile> => invoke('save_payroll_profile', { dto });

/** `on`: cualquier día (AAAA-MM-DD) del período que se quiere ver. */
export const getPayrollPreview = (periodKind: PeriodKind, on: string): Promise<PayrollPreview> =>
  invoke('get_payroll_preview', { periodKind, on });

export const closePayroll = (
  periodKind: PeriodKind, on: string, workerIds: string[], warnings: string[],
): Promise<CloseResult> => invoke('close_payroll', { periodKind, on, workerIds, warnings });

export const listPayrollSettlements = (limit = 200): Promise<Settlement[]> =>
  invoke('list_payroll_settlements', { limit });

export const markPayrollPaid = (id: number, paidOn: string, note: string | null): Promise<Settlement> =>
  invoke('mark_payroll_paid', { id, paidOn, note });

interface Board {
  today: string;
  workdays: { payload: WorkdayExport; complete: boolean }[];
  absences: { worker_id: string; day: string }[];
}

/** Jornadas resumidas del período, para avisar de las que faltan. Solo lee. */
export async function loadPayrollBoard(start: string, end: string): Promise<{
  today: string; workdays: WorkdayExport[]; absences: string[];
}> {
  const board = await invoke<Board>('get_workday_board', { from: start, to: end > addDays(start, 399) ? addDays(start, 399) : end, summary: true });
  return {
    today: board.today,
    workdays: board.workdays.filter(item => item.complete).map(item => item.payload),
    absences: board.absences.map(item => `${item.worker_id}|${item.day}`),
  };
}
