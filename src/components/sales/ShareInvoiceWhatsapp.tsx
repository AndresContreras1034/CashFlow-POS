import { useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import type { SaleDetail } from '../../types';
import { getCustomer } from '../../services/customers.service';
import { getSettings } from '../../services/settings.service';
import { useStoreAssignments } from '../../context/StoreAssignments';
import { errorMessage } from '../../utils/audit';
import { exportName, localDay, unusedName } from '../../utils/exportName';
import { formatMoney } from '../../utils/format';
import { saveFile } from '../../utils/saveFile';
import { createSalesHistoryInvoice, storeAsCustomer } from '../../utils/salesHistoryInvoice';
import {
  buildInvoiceMessage, shareInvoiceViaWhatsapp, whatsappResultMessage,
} from '../../utils/whatsappShare';
import { getWorkerProfile } from '../../utils/workerProfile';
import { createWorkdayInvoicesPdf } from '../../utils/workdayInvoicePdf';

const MAX_PDF_BYTES = 20 * 1024 * 1024;

/** Botón «Compartir PDF por WhatsApp» del detalle de una venta (solo celular). */
export function ShareInvoiceWhatsapp({ sale }: { sale: SaleDetail }) {
  const { stores } = useStoreAssignments();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  async function handleShare() {
    if (busy || sale.status !== 'completed') return;
    setBusy(true);
    setNotice(null);
    try {
      const store = stores.find(item => item.id === sale.store_id);
      const customer = sale.customer_id !== null
        ? await getCustomer(sale.customer_id)
        : store ? storeAsCustomer(store) : null;
      const invoice = createSalesHistoryInvoice(sale, customer, getWorkerProfile().name);
      const settings = await getSettings();
      const pdf = createWorkdayInvoicesPdf([invoice], 'portrait', settings);
      const blob = pdf.output('blob');
      if (blob.size === 0 || blob.size > MAX_PDF_BYTES) {
        throw new Error('El PDF está vacío o supera el límite de 20 MB.');
      }
      const soldAt = new Date(sale.created_at);
      const person = customer?.name ?? store?.name ?? sale.created_by;
      const fileName = unusedName(exportName(`Factura-${sale.id}`, localDay(soldAt), soldAt, person, 'pdf'));
      const result = await shareInvoiceViaWhatsapp({
        fileName,
        pdf: blob,
        rawPhone: customer?.phone,
        message: buildInvoiceMessage(customer?.name ?? null, sale.id, formatMoney(sale.total), settings.business_name || undefined),
      }, { saveFile, openUrl: url => openUrl(url) });
      setNotice(whatsappResultMessage(result));
    } catch (cause) {
      setNotice({ ok: false, text: `No se pudo preparar la factura para WhatsApp: ${errorMessage(cause)}` });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        className="btn"
        type="button"
        onClick={() => void handleShare()}
        disabled={busy || sale.status !== 'completed'}
        title={sale.status !== 'completed' ? 'Solo se pueden compartir facturas de ventas completadas' : undefined}
      >
        {busy ? 'Preparando…' : 'Compartir PDF por WhatsApp'}
      </button>
      {notice && (
        <div role="status" className={notice.ok ? 'sales-history-print-success' : 'form-error'}>{notice.text}</div>
      )}
    </>
  );
}
