import { listDeliveryResults } from '../../services/mobileApp.service';
import { bogotaDate } from '../../utils/mobileWorkday';
import { useEffect, useState } from 'react';
import {
  ACTIVITY_EVENT, CREDITS_CHANGED, getPendingSummary, listCredits, listReports, listSalesInRange,
} from '../../services/mobileApp.service';
import { formatMoney } from '../../utils/format';
import { colombiaDay } from '../../utils/liveDay';
import { isMobileApp } from '../../utils/mobileMode';
import { buildMyDay, pendingText, type MyDay } from '../../utils/myDay';

import { scheduleUiRefresh } from '../../utils/accessibility';

const REFRESH_MS = 60_000;

/** Tarjeta «Mi día»: ventas, dinero que debes tener, fiado, abonos y lo que falta por enviar. */
export function MyDayCardView({ day }: { day: MyDay }) {
  const waiting = day.pending.unconfirmedWorkdays;
  return (
    <section className="informes-card informes-summary" aria-label="Mi día">
      <span className="informes-label">Mi día</span>
      <strong className="informes-total informes-num">{formatMoney(day.total)}</strong>
      <span className="informes-sub">{day.sales} {day.sales === 1 ? 'venta' : 'ventas'} hoy</span>
      <dl className="informes-stack">
        <div>
          <dt className="informes-label">Dinero que debes tener</dt>
          <dd className="informes-num"><strong>{formatMoney(day.expectedCash)}</strong></dd>
          <dd className="informes-hint">
            Cobrado en ventas {formatMoney(day.collected)} + abonos {formatMoney(day.expectedCash - day.collected - day.deliveryCollected)}
            {day.deliveryCollected > 0 && <> + cobrado al entregar {formatMoney(day.deliveryCollected)}</>}.
            En las ventas no se pregunta el método.
            {day.abonosTotal > day.expectedCash - day.collected - day.deliveryCollected && <> Aparte, por transferencia: {formatMoney(day.abonosTotal - (day.expectedCash - day.collected - day.deliveryCollected))}.</>}
          </dd>
        </div>
        <div>
          <dt className="informes-label">Fiado hoy</dt>
          <dd className="informes-num"><strong>{formatMoney(day.credit)}</strong></dd>
        </div>
        <div>
          <dt className="informes-label">Abonos cobrados hoy</dt>
          <dd className="informes-num"><strong>{formatMoney(day.abonosTotal)}</strong> · {day.abonosCount} {day.abonosCount === 1 ? 'abono' : 'abonos'}</dd>
        </div>
      </dl>
      <p className="informes-compare" role="status">{pendingText(day.pending)}</p>
      {waiting > 0 && (
        <p className="informes-hint">
          {waiting === 1 ? '1 jornada enviada espera' : `${waiting} jornadas enviadas esperan`} la confirmación del PC.
        </p>
      )}
    </section>
  );
}

/** Carga los datos reales del día. Sin datos (o fuera del celular) no pinta nada. */
export function MyDayCard({ workerId }: { workerId: string }) {
  const [day, setDay] = useState<MyDay | null>(null);
  useEffect(() => {
    if (!isMobileApp()) return undefined;
    let live = true;
    const load = () => {
      const today = colombiaDay(Date.now());
      void (async () => {
        const reports = await listReports(workerId, today);
        const [sales, credits, pending, deliveries] = await Promise.all([
          listSalesInRange(today, today), listCredits(), getPendingSummary(reports), listDeliveryResults(workerId),
        ]);
        if (!live) return;
        const payments = credits.flatMap(row => row.payments);
        // Lo cobrado al entregar que ya entró como abono no se suma otra vez. Se mira por visita
        // (venta y día): «Marcar de nuevo» crea otro registro y solo cuenta el último.
        const paymentIds = new Set(payments.map(payment => payment.id));
        const visit = (result: { saleId: string; entryDay: string }) => `${result.saleId}|${result.entryDay}`;
        const asPayment = new Set((deliveries ?? []).filter(result => paymentIds.has(result.id)).map(visit));
        setDay(buildMyDay(sales, payments, today, {
          sales: pending.sales,
          reports: pending.reports,
          returnReports: pending.returnReports,
          deliveryResults: pending.deliveryResults,
          unconfirmedWorkdays: pending.unconfirmed.length,
        }, [...new Map((deliveries ?? []).filter(result => bogotaDate(result.at) === today)
          .sort((a, b) => a.at.localeCompare(b.at)).map(result => [visit(result), result])).values()]
          .reduce((sum, result) => sum + (result.status === 'delivered' && !asPayment.has(visit(result)) ? result.collected ?? 0 : 0), 0)));
      })().catch(() => { /* Es un resumen: si falla, el resto de la pantalla sigue. */ });
    };
    load();
    const stopRefresh = scheduleUiRefresh(load, REFRESH_MS);
    globalThis.addEventListener(ACTIVITY_EVENT, load);
    globalThis.addEventListener(CREDITS_CHANGED, load);
    return () => {
      live = false;
      stopRefresh();
      globalThis.removeEventListener(ACTIVITY_EVENT, load);
      globalThis.removeEventListener(CREDITS_CHANGED, load);
    };
  }, [workerId]);
  return day ? <MyDayCardView day={day} /> : null;
}
