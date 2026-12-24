import { invoke } from '@tauri-apps/api/core';

export type CalendarKind = 'payroll' | 'debt' | 'fiado';

export interface CalendarEntry {
  kind: CalendarKind;
  date: string;
  title: string;
  /** Centésimas; null en nómina (se calcula al liquidar). */
  amount: number | null;
  overdue: boolean;
  count: number;
  debt_id: number | null;
}

export interface PaymentsCalendar {
  today: string;
  until: string;
  entries: CalendarEntry[];
  debts_truncated: boolean;
  to_pay_total: number;
  to_collect_total: number;
}

export const getPaymentsCalendar = (days = 30): Promise<PaymentsCalendar> =>
  invoke('get_payments_calendar', { days });
