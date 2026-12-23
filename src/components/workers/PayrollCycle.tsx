import { useEffect, useState } from 'react';
import { ActionButton } from '../ui/ActionButton';
import { getPayrollDueNotice, savePayrollCycle } from '../../services/payroll.service';
import {
  buildCycleDto, CYCLE_MODE_LABELS, dueNoticeText, type CycleMode, type PayrollDueNotice, type PayrollSettings,
} from '../../utils/payroll';

const MODES = Object.keys(CYCLE_MODE_LABELS) as CycleMode[];

/** Aviso de pago próximo (0–5 días). Sin aviso si el backend devuelve null (calendario o aún falta). */
export function PayrollDueBanner({ refreshKey }: { refreshKey: unknown }) {
  const [notice, setNotice] = useState<PayrollDueNotice | null>(null);
  useEffect(() => {
    let current = true;
    getPayrollDueNotice().then(
      value => { if (current) setNotice(value); },
      () => { if (current) setNotice(null); },
    );
    return () => { current = false; };
  }, [refreshKey]);
  if (!notice) return null;
  return <p className="workers-notice payroll-due" role="status" aria-label="Aviso de pago próximo">{dueNoticeText(notice)}</p>;
}

const HELP: Record<CycleMode, string> = {
  calendar: 'Los períodos son los de siempre: semana (lunes a domingo), quincena o mes calendario, según el período de pago.',
  every_n_days: 'Los períodos duran N días seguidos (1 a 31) contados desde la fecha de inicio; cada uno empieza el día siguiente al fin del anterior. Se paga el último día del período.',
  pay_day: 'El período termina EN el día de pago (1 a 28, inclusive) y empieza el día siguiente del mes anterior. Ejemplo: día 15 → del 16 del mes pasado al 15 de este mes.',
};

/** Ciclo de corte (NOM-6). El backend vuelve a validar y calcula los períodos. */
export function PayrollCycleFields({ rules, onSaved }: { rules: PayrollSettings | null; onSaved: () => void }) {
  const [mode, setMode] = useState<CycleMode>('calendar');
  const [days, setDays] = useState('15');
  const [anchor, setAnchor] = useState('');
  const [payDay, setPayDay] = useState('15');

  useEffect(() => {
    if (!rules) return;
    setMode(rules.cycle_mode ?? 'calendar');
    setDays(String(rules.cycle_days ?? 15));
    setAnchor(rules.cycle_anchor ?? '');
    setPayDay(String(rules.cycle_pay_day ?? 15));
  }, [rules]);

  const save = async () => {
    const built = buildCycleDto(mode, days, anchor, payDay);
    if (built.error !== null) throw new Error(built.error);
    await savePayrollCycle(built.dto);
    onSaved();
    return 'Ciclo guardado. Solo cambian los períodos nuevos: lo ya liquidado no se toca.';
  };

  return (
    <fieldset className="payroll-rules">
      <legend>Ciclo de corte</legend>
      <label>Cómo se corta el período
        <select value={mode} onChange={event => setMode(event.target.value as CycleMode)} aria-label="Ciclo de corte">
          {MODES.map(item => <option key={item} value={item}>{CYCLE_MODE_LABELS[item]}</option>)}
        </select>
      </label>
      {mode === 'every_n_days' && (
        <>
          <label>Días del ciclo (1 a 31)
            <input inputMode="numeric" value={days} onChange={event => setDays(event.target.value)} aria-label="Días del ciclo" />
          </label>
          <label>Fecha de inicio
            <input type="date" value={anchor} onChange={event => setAnchor(event.target.value)} aria-label="Fecha de inicio del ciclo" />
          </label>
        </>
      )}
      {mode === 'pay_day' && (
        <label>Día de pago (1 a 28)
          <input inputMode="numeric" value={payDay} onChange={event => setPayDay(event.target.value)} aria-label="Día de pago" />
        </label>
      )}
      <p className="payroll-help">{HELP[mode]}</p>
      <ActionButton className="workers-button" disabled={!rules} action={save} pendingLabel="Guardando…" errorPrefix="No se pudo guardar el ciclo">Guardar ciclo</ActionButton>
    </fieldset>
  );
}
