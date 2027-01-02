import { MoneyInput } from '../ui/MoneyInput';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { useSettings } from '../../context/AppContext';
import { useAction } from '../../hooks/useAction';
import { ActionButton, ActionSpinner, ActionStatus } from '../ui/ActionButton';
import {
  closePayroll, getPayrollPreview, getPayrollSettings, listPayrollProfiles, listPayrollSettlements, loadPayrollBoard,
  markPayrollPaid, previewPayrollProration, savePayrollAdvanceReserve, savePayrollProfile, savePayrollSettings,
} from '../../services/payroll.service';
import { savePurchasePdf } from '../../services/purchases.service';
import { saveReportCsv } from '../../services/reports.service';
import { errorMessage } from '../../utils/audit';
import { askConfirm } from '../../utils/confirm';
import { formatMoney, parseMoneyInput } from '../../utils/format';
import {
  adjustmentReference,
  bpsToPercentText, closeWarnings, commissionOnCreditText, dayAfter, dayBefore, lineState, parsePercentToBps, payrollCsv, payrollCsvReport, payrollNotices,
  payrollPeriodLabel, PERIOD_LABELS, PRORATION_METHOD_LABELS, settlementsCsv, type PayrollPreview, type PayrollProfile,
  type PayrollSettings, type PeriodKind, type ProrationMethod, type ProrationPreview, type Settlement,
} from '../../utils/payroll';
import type { FieldWorker } from '../../services/fieldTeam.service';
import { countOpenSaleEdits } from '../../services/saleEdits.service';
import { countPendingSellerReturnReports } from '../../services/sellerReports.service';
import { listWorkdayCash } from '../../services/workdayImport.service';
import { daysBetween } from '../../utils/weeklyClose';
import { buildCoverage } from '../../utils/workdaySync';
import type { WorkdayExport } from '../../types/workforce';
import { PayrollCycleFields, PayrollDueBanner } from './PayrollCycle';
import { EmptyState } from '../ui/EmptyState';
import { Skeleton } from '../ui/Skeleton';
import './Payroll.css';

const PERIODS: PeriodKind[] = ['weekly', 'biweekly', 'monthly'];

const centsToInput = (cents: number, decimals: number): string => {
  if (cents === 0) return '';
  const whole = Math.floor(cents / 100);
  const fraction = String(cents % 100).padStart(2, '0');
  return decimals > 0 ? `${whole}.${fraction.slice(0, decimals)}` : String(whole);
};

interface ViewProps {
  preview: PayrollPreview;
  notices: string[];
}

const signedMoney = (value: number, money: (v: number) => string) => (value > 0 ? `+${money(value)}` : money(value));

/** Tabla del período: sin datos propios, para poder probarla sin la base. */
export function PayrollView({ preview, notices }: ViewProps) {
  const money = (value: number) => formatMoney(value, undefined, preview.currency_decimals);
  const total = (pick: (line: PayrollPreview['lines'][number]) => number) => preview.lines.reduce((sum, line) => sum + pick(line), 0);
  return (
    <div className="payroll-body">
      {notices.length > 0 && (
        <ul className="payroll-notices" role="status" aria-label="Avisos del pago al personal">
          {notices.map(notice => <li key={notice}>{notice}</li>)}
        </ul>
      )}
      {preview.lines.length === 0 ? (
        <EmptyState
          title="Sin personas en el equipo"
          text="Cuando haya trabajadores registrados aparecerán aquí. Define su sueldo y comisión en «Condiciones de pago»."
        />
      ) : (
        <div className="payroll-table-wrap">
          <table className="payroll-table">
            <caption className="payroll-sr">Pago al personal del {payrollPeriodLabel(preview.period_start, preview.period_end)}</caption>
            <thead>
              <tr>
                <th scope="col">Persona</th>
                <th scope="col">Sueldo del período</th>
                <th scope="col">Ventas</th>
                <th scope="col">Total ventas</th>
                <th scope="col">Devoluciones</th>
                <th scope="col">Ajustes de períodos liquidados</th>
                <th scope="col">Comisión %</th>
                <th scope="col">Comisión</th>
                <th scope="col">Total a pagar</th>
                <th scope="col">Reserva para anticipos</th>
                <th scope="col">A pagar ahora</th>
                <th scope="col">Estado</th>
              </tr>
            </thead>
            <tbody>
              {preview.lines.map(line => (
                <tr key={line.worker_id} className={!line.configured ? 'payroll-row--muted' : line.pending_workdays > 0 ? 'payroll-row--warn' : undefined} title={line.formula}>
                  <th scope="row">{line.name}<small>{line.role}</small></th>
                  <td>{money(line.base_amount)}{line.proration_num !== line.proration_den && <small>{`${line.proration_num}/${line.proration_den} del sueldo`}</small>}</td>
                  <td>{line.sales_count}</td>
                  <td>
                    {money(line.sales_total)}
                    {line.credit_pending > 0 && <small>{`de lo cual fiado pendiente: ${money(line.credit_pending)}`}</small>}
                  </td>
                  <td>{money(line.returns_total)}</td>
                  <td className="payroll-adjustments">
                    {line.edit_adjustments_total !== 0 ? <b>{signedMoney(line.edit_adjustments_total, money)}</b> : money(0)}
                    {line.edit_adjustments.map(item => (
                      <small key={`${item.kind ?? 'edit'}-${item.id}`} className={item.counted ? undefined : 'payroll-adjustments--skipped'}>
                        {`${item.invoice ?? `venta #${item.sale_id}`} · ${adjustmentReference(item, 8)}: ${signedMoney(item.delta, money)}${item.counted ? '' : ' (venta anulada, no cuenta)'}`}
                      </small>
                    ))}
                  </td>
                  <td>{line.receives_commission ? `${bpsToPercentText(line.commission_bps)} %${line.own_commission ? '' : ' (general)'}` : 'No recibe'}</td>
                  <td>
                    {money(line.commission_amount)}
                    {line.commission_on_credit > 0 && <small className="payroll-credit-note">{commissionOnCreditText(money(line.commission_on_credit))}</small>}
                  </td>
                  <td><b>{money(line.total_pay)}</b></td>
                  <td>{money(line.advance_reserve)}{line.advance_reserve_bps > 0 && <small>{`${bpsToPercentText(line.advance_reserve_bps)} % del total`}</small>}</td>
                  <td><b>{money(line.net_to_pay_now)}</b></td>
                  <td>{lineState(line)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="payroll-total">
                <th scope="row">Total</th>
                <td>{money(total(line => line.base_amount))}</td>
                <td>{total(line => line.sales_count)}</td>
                <td>{money(total(line => line.sales_total))}</td>
                <td>{money(total(line => line.returns_total))}</td>
                <td>{money(total(line => line.edit_adjustments_total))}</td>
                <td />
                <td>{money(total(line => line.commission_amount))}</td>
                <td>{money(total(line => line.total_pay))}</td>
                <td>{money(total(line => line.advance_reserve))}</td>
                <td>{money(total(line => line.net_to_pay_now))}</td>
                <td>{notices.length > 0 ? 'Parcial' : 'Final'}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}

interface Props {
  /** Equipo activo, para saber qué jornadas faltan por importar. */
  workers: FieldWorker[];
  /** Cambia cuando llegan jornadas nuevas. */
  refreshKey: unknown;
}

export function PayrollTab({ workers, refreshKey }: Props) {
  const { settings: app } = useSettings();
  const decimals = app.currency_decimals;
  const [rules, setRules] = useState<PayrollSettings | null>(null);
  const [kind, setKind] = useState<PeriodKind | null>(null);
  const [on, setOn] = useState<string | null>(null);
  const [preview, setPreview] = useState<PayrollPreview | null>(null);
  const [missing, setMissing] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [history, setHistory] = useState<Settlement[] | null>(null);
  const [profiles, setProfiles] = useState<PayrollProfile[] | null>(null);
  const [version, setVersion] = useState(0);

  const reload = useCallback(() => setVersion(value => value + 1), []);

  useEffect(() => {
    getPayrollSettings().then(
      loaded => { setRules(loaded); setKind(current => current ?? loaded.period_kind); },
      cause => setError(`No se pudieron leer las reglas: ${errorMessage(cause)}`),
    );
  }, [version]);

  useEffect(() => {
    if (kind === null) return;
    let current = true;
    setError(null);
    (async () => {
      const anchor = on ?? new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
      const loaded = await getPayrollPreview(kind, anchor);
      const board = await loadPayrollBoard(loaded.period_start, loaded.period_end).catch(() => null);
      if (!current) return;
      setPreview(loaded);
      if (board === null) {
        setMissing({});
        return;
      }
      // Jornadas que se esperaban dentro del período y aún no llegan (misma regla que Recepción).
      const span = Math.min(daysBetween(loaded.period_start, board.today) + 1, 400);
      const rows = span >= 1
        ? buildCoverage(workers, board.workdays as WorkdayExport[], { receipts: {}, absences: board.absences }, board.today, span)
        : [];
      setMissing(Object.fromEntries(rows.map(row => [row.worker.id, row.missing.filter(day => day >= loaded.period_start && day <= loaded.period_end)])));
    })().catch(cause => { if (current) setError(`No se pudo calcular el período: ${errorMessage(cause)}`); });
    return () => { current = false; };
  }, [kind, on, version, workers, refreshKey]);

  useEffect(() => {
    listPayrollSettlements().then(setHistory, cause => setError(`No se pudo leer el historial: ${errorMessage(cause)}`));
    listPayrollProfiles().then(setProfiles, cause => setError(`No se pudieron leer las condiciones: ${errorMessage(cause)}`));
  }, [version]);

  const notices = useMemo(() => preview ? payrollNotices(preview, missing) : [], [preview, missing]);
  const closable = preview?.lines.filter(line => line.configured && !line.settlement) ?? [];

  const exportFile = async (type: 'pdf' | 'csv') => {
    if (!preview) return;
    setNotice(null);
    {
      if (type === 'csv') {
        const report = payrollCsvReport(preview, notices);
        const path = await save({ defaultPath: report.filename, filters: [{ name: 'CSV', extensions: ['csv'] }] });
        if (!path) return { message: 'Guardado cancelado', silent: true };
        await saveReportCsv(path, payrollCsv(preview, notices));
      } else {
        const { createPayrollPdf } = await import('../../utils/payrollPdf');
        const bytes = new Uint8Array(createPayrollPdf(preview, notices, app.business_name).output('arraybuffer'));
        const path = await save({ defaultPath: `pago-personal-${preview.period_start}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
        if (!path) return { message: 'Guardado cancelado', silent: true };
        await savePurchasePdf(/\.pdf$/i.test(path) ? path : `${path}.pdf`, Array.from(bytes));
      }
      return `${type.toUpperCase()} guardado`;
    }
  };

  const confirmClose = async () => {
    if (!preview || !kind || closable.length === 0) return false;
    const partial = notices.length > 0 ? '\n\nHay avisos de datos parciales; quedarán anotados en la liquidación.' : '';
    // Antes de cerrar se mira lo que todavía puede mover la cifra. No bloquea: el dueño decide.
    const [edits, reports, cash] = await Promise.allSettled([
      countOpenSaleEdits(),
      countPendingSellerReturnReports(),
      listWorkdayCash(preview.period_start, preview.period_end),
    ]);
    const warnings = closeWarnings({
      openEdits: edits.status === 'fulfilled' ? edits.value : null,
      pendingReturnReports: reports.status === 'fulfilled' ? reports.value : null,
      cash: cash.status === 'fulfilled' ? cash.value : null,
    });
    const checks = warnings.length > 0
      ? `\n\nAntes de cerrar, revisa:\n- ${warnings.join('\n- ')}\n\n¿Cerrar de todas formas?`
      : '';
    return await askConfirm(`Se guardará la liquidación del ${payrollPeriodLabel(preview.period_start, preview.period_end)} para ${closable.length} ${closable.length === 1 ? 'persona' : 'personas'} con el porcentaje y sueldo de hoy. Después no se puede cambiar.${partial}${checks}`);
  };

  const closePeriod = async () => {
    if (!preview || !kind || closable.length === 0) throw new Error('No hay nada por cerrar en este período');
    setNotice(null);
    {
      const result = await closePayroll(kind, preview.period_start, closable.map(line => line.worker_id), notices.filter(text => !text.startsWith('El período sigue')));
      const text = `Liquidación guardada: ${result.created.length} ${result.created.length === 1 ? 'persona' : 'personas'}${result.already_closed.length ? `; ya estaban cerradas: ${result.already_closed.join(', ')}` : ''}.`;
      setNotice(text);
      reload();
      return text;
    }
  };

  const unclosedHint = preview?.in_progress ? 'El período no ha terminado.' : closable.length === 0 ? 'Nada por cerrar en este período.' : '';

  return (
    <section className="payroll" aria-label="Pago al personal">
      <div className="payroll-controls">
        <div className="payroll-week" role="group" aria-label="Período">
          <button type="button" className="workers-button" disabled={!preview} onClick={() => preview && setOn(dayBefore(preview))}>← Anterior</button>
          <strong>{preview ? payrollPeriodLabel(preview.period_start, preview.period_end) : 'Cargando…'}</strong>
          <button type="button" className="workers-button" disabled={!preview || preview.period_end >= preview.today} onClick={() => preview && setOn(dayAfter(preview))}>Siguiente →</button>
          {on !== null && <button type="button" className="workers-link-button" onClick={() => setOn(null)}>Ir al período actual</button>}
        </div>
        <label className="payroll-pick">
          <span>Período de pago</span>
          <select value={kind ?? ''} onChange={event => { setKind(event.target.value as PeriodKind); setOn(preview?.period_end ?? null); }}>
            {PERIODS.map(item => <option key={item} value={item}>{PERIOD_LABELS[item]}</option>)}
          </select>
        </label>
        <div className="payroll-export">
          <ActionButton className="workers-button" disabled={!preview || preview.lines.length === 0} action={() => exportFile('pdf')} pendingLabel="Generando…" errorPrefix="No se pudo guardar el PDF">Descargar PDF</ActionButton>
          <ActionButton className="workers-button" disabled={!preview || preview.lines.length === 0} action={() => exportFile('csv')} pendingLabel="Guardando…" errorPrefix="No se pudo guardar el CSV">Exportar CSV</ActionButton>
          <ActionButton className="workers-button workers-button--primary" title={unclosedHint} disabled={!preview || preview.in_progress || closable.length === 0} beforeRun={confirmClose} action={closePeriod} pendingLabel="Guardando…" errorPrefix="No se pudo cerrar la liquidación" successHideMs={12000}>Cerrar liquidación</ActionButton>
        </div>
      </div>
      <PayrollDueBanner refreshKey={version} />
      {preview && preview.overlap_warnings.length > 0 && (
        <ul className="payroll-notices" role="status" aria-label="Cruces con liquidaciones cerradas">
          {preview.overlap_warnings.map(text => <li key={text}>{text}</li>)}
        </ul>
      )}
      {error && <p className="workers-form-error" role="alert">{error}</p>}
      {notice && <p className="workers-notice" role="status">{notice}</p>}
      {!preview && !error && <Skeleton rows={4} label="Calculando el período…" />}
      {preview && <PayrollView preview={preview} notices={notices} />}

      <details className="payroll-card">
        <summary>Condiciones de pago</summary>
        <PayrollConditions rules={rules} profiles={profiles} decimals={decimals} onSaved={reload} />
      </details>

      <section className="payroll-card" aria-label="Historial de liquidaciones">
        <h3>Historial de liquidaciones</h3>
        <PayrollHistory items={history} onChanged={reload} />
        {(history?.length ?? 0) >= 200 && <p>Se muestran las 200 liquidaciones más recientes; las anteriores siguen guardadas.</p>}
      </section>
    </section>
  );
}

function PayrollConditions({ rules, profiles, decimals, onSaved }: {
  rules: PayrollSettings | null; profiles: PayrollProfile[] | null; decimals: number; onSaved: () => void;
}) {
  const [percent, setPercent] = useState('');
  const [period, setPeriod] = useState<PeriodKind>('monthly');
  const [method, setMethod] = useState<ProrationMethod>('commercial');
  const [days, setDays] = useState({ weekly: '7', biweekly: '15', monthly: '30' });
  const [example, setExample] = useState<ProrationPreview | null>(null);

  useEffect(() => {
    if (!rules) return;
    setPercent(bpsToPercentText(rules.default_commission_bps));
    setPeriod(rules.period_kind);
    setMethod(rules.proration_method);
    setDays({ weekly: String(rules.days_weekly), biweekly: String(rules.days_biweekly), monthly: String(rules.days_monthly) });
  }, [rules]);

  const parsedDays = useMemo(() => {
    const read = (text: string) => (/^\d{1,3}$/.test(text.trim()) && Number(text) >= 1 && Number(text) <= 366 ? Number(text) : null);
    const weekly = read(days.weekly);
    const biweekly = read(days.biweekly);
    const monthly = read(days.monthly);
    return weekly !== null && biweekly !== null && monthly !== null ? { weekly, biweekly, monthly } : null;
  }, [days]);

  // Vista previa en vivo: sueldo mensual de 1.500.000 pagado por quincena (la cuenta la hace el backend).
  useEffect(() => {
    if (!parsedDays) { setExample(null); return; }
    let current = true;
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
    previewPayrollProration({
      salary: 150_000_000, salaryPeriod: 'monthly', payKind: 'biweekly', method,
      daysWeekly: parsedDays.weekly, daysBiweekly: parsedDays.biweekly, daysMonthly: parsedDays.monthly, on: today,
    }).then(result => { if (current) setExample(result); }, () => { if (current) setExample(null); });
    return () => { current = false; };
  }, [method, parsedDays]);

  const saveRules = async () => {
    const bps = parsePercentToBps(percent);
    if (bps === null) throw new Error('El porcentaje debe estar entre 0 y 100, con hasta dos decimales');
    if (!parsedDays) throw new Error('Los días comerciales deben ser números enteros entre 1 y 366');
    {
      await savePayrollSettings({
        period_kind: period, default_commission_bps: bps, proration_method: method,
        days_weekly: parsedDays.weekly, days_biweekly: parsedDays.biweekly, days_monthly: parsedDays.monthly,
      });
      onSaved();
      return 'Reglas guardadas. Solo cambian los cálculos nuevos: lo ya liquidado no se toca.';
    }
  };

  return (
    <div className="payroll-conditions">
      <fieldset className="payroll-rules">
        <legend>Reglas generales</legend>
        <label>Período de pago por defecto
          <select value={period} onChange={event => setPeriod(event.target.value as PeriodKind)}>
            {PERIODS.map(item => <option key={item} value={item}>{PERIOD_LABELS[item]}</option>)}
          </select>
        </label>
        <label>Comisión general (%)
          <input inputMode="decimal" value={percent} onChange={event => setPercent(event.target.value)} aria-label="Comisión general en porcentaje" />
        </label>
        <ActionButton className="workers-button" disabled={!rules} action={saveRules} pendingLabel="Guardando…" errorPrefix="No se pudieron guardar las reglas">Guardar reglas</ActionButton>
      </fieldset>
      <PayrollCycleFields rules={rules} onSaved={onSaved} />
      <fieldset className="payroll-rules">
        <legend>Prorrateo del sueldo</legend>
        <label>Método
          <select value={method} onChange={event => setMethod(event.target.value as ProrationMethod)} aria-label="Método de prorrateo">
            {(Object.keys(PRORATION_METHOD_LABELS) as ProrationMethod[]).map(item => <option key={item} value={item}>{PRORATION_METHOD_LABELS[item]}</option>)}
          </select>
        </label>
        {method === 'commercial' && (
          <>
            <label>Días de la semana
              <input inputMode="numeric" value={days.weekly} onChange={event => setDays({ ...days, weekly: event.target.value })} aria-label="Días comerciales de la semana" />
            </label>
            <label>Días de la quincena
              <input inputMode="numeric" value={days.biweekly} onChange={event => setDays({ ...days, biweekly: event.target.value })} aria-label="Días comerciales de la quincena" />
            </label>
            <label>Días del mes
              <input inputMode="numeric" value={days.monthly} onChange={event => setDays({ ...days, monthly: event.target.value })} aria-label="Días comerciales del mes" />
            </label>
          </>
        )}
        <p className="payroll-help" role="status" aria-label="Vista previa del prorrateo">
          {example
            ? `Vista previa: sueldo mensual 1.500.000 pagado por quincena (${payrollPeriodLabel(example.period_start, example.period_end)}) = ${example.proration_num}/${example.proration_den} × 1.500.000 = ${formatMoney(example.amount, undefined, example.currency_decimals)}`
            : 'Vista previa: escribe días válidos (1 a 366).'}
        </p>
      </fieldset>
      <p className="payroll-help">
        Sueldo del período = sueldo base × (días del pago ÷ días del sueldo). Con «días comerciales» se usan los días de arriba
        (por defecto semana 7, quincena 15, mes 30); con «días reales» se cuentan los días del calendario del período pagado.
        Si el sueldo y el período son del mismo tipo se paga completo. La comisión es un porcentaje de todas las ventas completadas
        y no anuladas que hizo cada persona en el período, menos las devoluciones confirmadas de esas ventas. Las devoluciones se
        descuentan en el período en que se REGISTRAN (no por la fecha que se haya escrito): una devolución cargada después de cerrar
        un período se descuenta en el período en curso, y las liquidaciones ya cerradas no se modifican. Si las devoluciones superan
        las ventas del período, la comisión es 0 y el exceso no se arrastra al siguiente. Si una venta se anula después de cerrar
        su período, la liquidación ya cerrada no se cambia: la comisión se descuenta en el próximo período que cierres. Cada liquidación cerrada guarda el método y los días que usó.
      </p>
      {profiles === null ? <Skeleton rows={3} /> : profiles.length === 0 ? (
        <EmptyState title="Aún no hay trabajadores" text="Crea trabajadores en la sección «Equipo»; luego define aquí su sueldo y comisión." />
      ) : (
        <div className="payroll-table-wrap">
          <table className="payroll-table">
            <thead><tr><th scope="col">Persona</th><th scope="col">Sueldo base</th><th scope="col">El sueldo es</th><th scope="col">Recibe comisión</th><th scope="col">% propio</th><th scope="col">% reservado para anticipos</th><th scope="col" /></tr></thead>
            <tbody>
              {profiles.map(profile => <ProfileRow key={profile.worker_id} profile={profile} decimals={decimals} defaultBps={rules?.default_commission_bps ?? null} onSaved={onSaved} />)}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Fila de condiciones de una persona (exportada para pruebas). */
export function ProfileRow({ profile, decimals, defaultBps, onSaved }: {
  profile: PayrollProfile; decimals: number; defaultBps: number | null; onSaved: () => void;
}) {
  const [salary, setSalary] = useState(centsToInput(profile.base_salary, decimals));
  const [period, setPeriod] = useState(profile.salary_period);
  const [receives, setReceives] = useState(profile.receives_commission);
  const [percent, setPercent] = useState(profile.commission_bps === null ? '' : bpsToPercentText(profile.commission_bps));
  const [reserve, setReserve] = useState(bpsToPercentText(profile.advance_reserve_bps ?? 0));
  const submit = async () => {
    const reserveBps = reserve.trim() === '' ? 0 : parsePercentToBps(reserve);
    if (reserveBps === null) throw new Error('La reserva para anticipos debe estar entre 0 y 100 %, con hasta dos decimales');
    const cents = salary.trim() === '' ? 0 : parseMoneyInput(salary.replace(',', '.'), decimals);
    if (cents === null) throw new Error('Sueldo no válido');
    const bps = percent.trim() === '' ? null : parsePercentToBps(percent);
    if (percent.trim() !== '' && bps === null) throw new Error('El porcentaje debe estar entre 0 y 100');
    await savePayrollProfile({ worker_id: profile.worker_id, base_salary: cents, salary_period: period, receives_commission: receives, commission_bps: bps });
    if (reserveBps !== (profile.advance_reserve_bps ?? 0)) await savePayrollAdvanceReserve(profile.worker_id, reserveBps);
    onSaved();
    return `Condiciones de ${profile.name} guardadas`;
  };

  return (
    <tr className={profile.is_active ? undefined : 'payroll-row--muted'}>
      <th scope="row">{profile.name}<small>{profile.is_active ? profile.role : 'Inactivo'}</small></th>
      <td><MoneyInput placeholder="0" value={salary} onValueChange={raw => setSalary(raw)} aria-label={`Sueldo base de ${profile.name}`} /></td>
      <td>
        <select value={period} onChange={event => setPeriod(event.target.value as PeriodKind)} aria-label={`Período del sueldo de ${profile.name}`}>
          {PERIODS.map(item => <option key={item} value={item}>{PERIOD_LABELS[item]}</option>)}
        </select>
      </td>
      <td><input type="checkbox" checked={receives} onChange={event => setReceives(event.target.checked)} aria-label={`${profile.name} recibe comisión`} /></td>
      <td><input inputMode="decimal" placeholder={defaultBps === null ? 'general' : `${bpsToPercentText(defaultBps)} (general)`} value={percent} onChange={event => setPercent(event.target.value)} aria-label={`Porcentaje propio de ${profile.name}`} /></td>
      <td><input inputMode="decimal" placeholder="0" value={reserve} onChange={event => setReserve(event.target.value)} aria-label={`Porcentaje reservado para anticipos de ${profile.name}`} /></td>
      <td><ActionButton className="workers-button" action={submit} pendingLabel="Guardando…" errorPrefix="No se pudo guardar">Guardar</ActionButton></td>
    </tr>
  );
}

function PayrollHistory({ items, onChanged }: { items: Settlement[] | null; onChanged: () => void }) {
  const [payingId, setPayingId] = useState<number | null>(null);
  const [paidOn, setPaidOn] = useState(() => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }));
  const [note, setNote] = useState('');
  const payAction = useAction({ errorPrefix: 'No se pudo marcar como pagada' });

  if (items === null) return <Skeleton rows={3} />;
  if (items.length === 0) {
    return <EmptyState title="Todavía no hay liquidaciones" text="Cuando termine un período, usa «Cerrar liquidación» para guardarlo y llevar el historial de pagos." />;
  }

  const pay = async (id: number) => {
    await markPayrollPaid(id, paidOn, note.trim() || null);
    setPayingId(null);
    setNote('');
    onChanged();
    return `Liquidación marcada como pagada el ${paidOn}`;
  };

  const exportHistory = async () => {
    const path = await save({ defaultPath: 'liquidaciones-personal.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (!path) return { message: 'Guardado cancelado', silent: true };
    await saveReportCsv(path, settlementsCsv(items));
    return 'Historial exportado';
  };

  return (
    <>
      <ActionStatus state={payAction.state} message={payAction.message} banner />
      <div className="payroll-table-wrap">
        <table className="payroll-table">
          <thead><tr><th scope="col">Persona</th><th scope="col">Período</th><th scope="col">Comisión %</th><th scope="col">Total pagado / a pagar</th><th scope="col">Estado</th><th scope="col" /></tr></thead>
          <tbody>
            {items.map(item => (
              <tr key={item.id} title={item.formula}>
                <th scope="row">{item.worker_name}<small>Cerrada {item.closed_at}{item.closed_by ? ` por ${item.closed_by}` : ''}</small></th>
                <td>{payrollPeriodLabel(item.period_start, item.period_end)}{item.proration_num !== item.proration_den && <small>{`Prorrateo ${item.proration_num}/${item.proration_den} (${PRORATION_METHOD_LABELS[item.proration_method].toLowerCase()})`}</small>}</td>
                <td>{item.receives_commission ? `${bpsToPercentText(item.commission_bps)} %` : 'No recibe'}</td>
                <td><b>{formatMoney(item.total_pay, undefined, item.currency_decimals)}</b>{item.warnings.length > 0 && <small>Cerrada con avisos de datos parciales</small>}{item.commission_on_credit > 0 && <small>{commissionOnCreditText(formatMoney(item.commission_on_credit, undefined, item.currency_decimals))}</small>}{item.advance_reserve > 0 && <small>{`Reserva para anticipos: ${formatMoney(item.advance_reserve, undefined, item.currency_decimals)}`}</small>}{item.edit_adjustments_total !== 0 && <small>{`Incluye ajustes por edición: ${signedMoney(item.edit_adjustments_total, value => formatMoney(value, undefined, item.currency_decimals))}`}</small>}</td>
                <td>{item.paid_on ? <>Pagada el {item.paid_on}{item.paid_note && <small>{item.paid_note}</small>}</> : 'Por pagar'}</td>
                <td>
                  {!item.paid_on && payingId !== item.id && <button type="button" className="workers-button" onClick={() => setPayingId(item.id)}>Marcar pagada</button>}
                  {payingId === item.id && (
                    <span className="payroll-pay">
                      <input type="date" value={paidOn} onChange={event => setPaidOn(event.target.value)} aria-label="Fecha de pago" />
                      <input placeholder="Nota (opcional)" maxLength={500} value={note} onChange={event => setNote(event.target.value)} aria-label="Nota de pago" />
                      <button type="button" className="workers-button workers-button--primary" disabled={payAction.pending} aria-busy={payAction.pending} onClick={() => void payAction.run(() => pay(item.id))}>{payAction.pending ? <><ActionSpinner /> Guardando…</> : 'Guardar'}</button>
                      <button type="button" className="workers-link-button" onClick={() => setPayingId(null)}>Cancelar</button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ActionButton className="workers-button" action={exportHistory} pendingLabel="Exportando…" errorPrefix="No se pudo exportar">Exportar historial (CSV)</ActionButton>
    </>
  );
}
