import { useRef, useState } from 'react';
import { ActionButton } from '../ui/ActionButton';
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
import { openExternal } from '../../utils/openExternal';
import { listCredits } from '../../services/mobileApp.service';
import { debtByStore } from '../../utils/storeDebt';
import {
  buildInvoiceMessage, buildInvoiceText, buildWhatsappUrl, parsePhoneInput, shareInvoiceViaWhatsapp, whatsappResultMessage,
} from '../../utils/whatsappShare';
import { getWorkerProfile } from '../../utils/workerProfile';
import { createWorkdayInvoicesPdf } from '../../utils/workdayInvoicePdf';

const MAX_PDF_BYTES = 20 * 1024 * 1024;

/** Deuda total de la tienda; si no se puede leer, la factura sale sin ese dato. */
async function storeDebtTotal(storeId: string | null | undefined, saleId: number): Promise<number | undefined> {
  if (!storeId) return undefined;
  try {
    const rows = await listCredits();
    // Una venta de antes de que la tienda volviera del PC guarda el id viejo: manda el de su fiado.
    const id = rows.find(row => row.saleId === saleId)?.storeId ?? storeId;
    return debtByStore(rows).get(id)?.balance || undefined;
  } catch {
    return undefined;
  }
}

/** Botón «Compartir PDF por WhatsApp» del detalle de una venta (solo celular). */
export function ShareInvoiceWhatsapp({ sale }: { sale: SaleDetail }) {
  const { stores, updateStore } = useStoreAssignments();
  // Sin teléfono guardado se pide aquí; «guardar en la tienda» queda marcado para la próxima vez.
  const [askPhone, setAskPhone] = useState(false);
  const [phoneInput, setPhoneInput] = useState('');
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [savePhone, setSavePhone] = useState(true);
  const sending = useRef(false);

  /** Abre DIRECTO el chat del cliente con el texto de la factura (sin PDF). */
  async function handleSend() {
    if (sale.status !== 'completed') return null;
    if (sending.current) return null; // doble toque: un solo chat
    sending.current = true;
    try {
      const store = stores.find(item => item.id === sale.store_id);
      const customer = sale.customer_id !== null ? await getCustomer(sale.customer_id) : null;
      const known = customer?.phone ?? store?.phone ?? null;
      const typed = askPhone ? phoneInput : '';
      const raw = typed.trim() ? typed : known;
      if (!raw?.trim()) {
        setAskPhone(true);
        const error = 'Este cliente no tiene teléfono. Escribe su número de WhatsApp y vuelve a tocar «Enviar factura».';
        setPhoneError(error);
        throw new Error(error);
      }
      const parsed = parsePhoneInput(raw);
      if (!parsed.ok) {
        setAskPhone(true);
        setPhoneError(parsed.error);
        throw new Error(parsed.error);
      }
      setPhoneError(null);
      const settings = await getSettings();
      const text = buildInvoiceText(sale, { storeName: store?.name ?? customer?.name ?? null, business: settings.business_name || null, totalDebt: await storeDebtTotal(sale.store_id, sale.id) });
      const opened = await openExternal(buildWhatsappUrl(parsed.phone, text));
      if (!opened.ok) throw new Error(`No se pudo abrir WhatsApp: ${opened.error}`);
      const typedNew = typed.trim() !== '' && parsed.stored !== known;
      if (typedNew && savePhone && store) {
        try {
          await updateStore({ ...store, phone: parsed.stored }, getWorkerProfile().id);
          setAskPhone(false);
          setPhoneInput('');
          return `Chat abierto con ${parsed.stored}. Número guardado en ${store.name}.`;
        } catch (cause) {
          return { message: `Chat abierto, pero no se pudo guardar el número en la tienda: ${errorMessage(cause)}`, failed: true };
        }
      }
      return `Chat abierto con ${parsed.stored}.`;
    } finally {
      sending.current = false;
    }
  }

  async function handleShare() {
    if (sale.status !== 'completed') return null;
    try {
      const store = stores.find(item => item.id === sale.store_id);
      const customer = sale.customer_id !== null
        ? await getCustomer(sale.customer_id)
        : store ? storeAsCustomer(store) : null;
      const debt = await storeDebtTotal(sale.store_id, sale.id);
      const invoice = createSalesHistoryInvoice(
        debt ? { ...sale, notes: [sale.notes, `Deuda total de la tienda a hoy: ${formatMoney(debt)}`].filter(Boolean).join(' · ') } : sale,
        customer, getWorkerProfile().name,
      );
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
      const outcome = whatsappResultMessage(result);
      return outcome ? { message: outcome.text, failed: !outcome.ok } : 'Compartir cancelado: no se envió nada.';
    } catch (cause) {
      throw new Error(`No se pudo preparar la factura para WhatsApp: ${errorMessage(cause)}`);
    }
  }

  const store = stores.find(item => item.id === sale.store_id);
  return (
    <>
    {askPhone && (
      <div className="share-invoice-phone">
        <label>
          <span>Teléfono de WhatsApp del cliente</span>
          <input
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="314 280 2480"
            value={phoneInput}
            maxLength={40}
            aria-invalid={phoneError !== null}
            onChange={event => { setPhoneInput(event.target.value); setPhoneError(null); }}
          />
        </label>
        {store && (
          <label>
            <input type="checkbox" checked={savePhone} onChange={event => setSavePhone(event.target.checked)} />
            <span>Guardar este número en {store.name}</span>
          </label>
        )}
        {phoneError && <p className="form-error" role="alert">{phoneError}</p>}
      </div>
    )}
    <ActionButton
      className="btn btn-primary"
      label="Enviar factura por WhatsApp"
      pendingLabel="Abriendo WhatsApp…"
      disabled={sale.status !== 'completed'}
      title={sale.status !== 'completed' ? 'Solo se pueden enviar facturas de ventas completadas' : undefined}
      feedbackOptions={{ successMs: 8000 }}
      onAction={handleSend}
    />
    <ActionButton
      className="btn"
      label="Compartir PDF por WhatsApp"
      pendingLabel="Preparando PDF…"
      disabled={sale.status !== 'completed'}
      title={sale.status !== 'completed' ? 'Solo se pueden compartir facturas de ventas completadas' : undefined}
      feedbackOptions={{ successMs: 8000 }}
      onAction={handleShare}
    />
    </>
  );
}
