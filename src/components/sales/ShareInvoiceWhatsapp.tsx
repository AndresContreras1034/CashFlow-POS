import { useRef, useState } from 'react';
import { ActionButton } from '../ui/ActionButton';
import type { SaleDetail } from '../../types';
import { getCustomer } from '../../services/customers.service';
import { getSettings } from '../../services/settings.service';
import { useStoreAssignments } from '../../context/StoreAssignments';
import { errorMessage } from '../../utils/audit';
import { localDay } from '../../utils/exportName';
import { formatMoney } from '../../utils/format';
import { sharePdfToWhatsapp } from '../../utils/sharePdf';
import { createSalesHistoryInvoice, storeAsCustomer } from '../../utils/salesHistoryInvoice';
import { openExternal } from '../../utils/openExternal';
import { listCredits } from '../../services/mobileApp.service';
import { debtByStore } from '../../utils/storeDebt';
import {
  buildInvoiceText, buildWhatsappUrl, parsePhoneInput,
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
    return debtByStore(rows).get(id)?.balance ?? 0;
  } catch {
    return undefined;
  }
}

/** Botones para enviar por WhatsApp la factura de una venta (solo celular). */
export function ShareInvoiceWhatsapp({ sale }: { sale: SaleDetail }) {
  const { stores, updateStore } = useStoreAssignments();
  // Sin teléfono guardado se pide aquí; «guardar en la tienda» queda marcado para la próxima vez.
  const [askPhone, setAskPhone] = useState(false);
  const [phoneInput, setPhoneInput] = useState('');
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [savePhone, setSavePhone] = useState(true);
  const sending = useRef(false);

  /** El PDF de la factura, con la deuda de la tienda si la hay. */
  async function invoicePdf(customer: Awaited<ReturnType<typeof getCustomer>> | null, settings: Awaited<ReturnType<typeof getSettings>>) {
    const store = stores.find(item => item.id === sale.store_id);
    const debt = await storeDebtTotal(sale.store_id, sale.id);
    const invoice = createSalesHistoryInvoice(
      debt ? { ...sale, notes: [sale.notes, `Deuda total de la tienda a hoy: ${formatMoney(debt)}`].filter(Boolean).join(' · ') } : sale,
      customer ?? (store ? storeAsCustomer(store) : null), getWorkerProfile().name,
    );
    const blob = createWorkdayInvoicesPdf([invoice], 'portrait', settings).output('blob');
    if (blob.size === 0 || blob.size > MAX_PDF_BYTES) throw new Error('El PDF está vacío o supera el límite de 20 MB.');
    return blob;
  }

  /** Abre DIRECTO el chat del cliente, con el PDF adjunto o con la factura escrita. */
  async function handleSend(asText: boolean) {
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
      if (asText) {
        const text = buildInvoiceText(sale, { storeName: store?.name ?? customer?.name ?? null, business: settings.business_name || null, totalDebt: await storeDebtTotal(sale.store_id, sale.id) });
        const opened = await openExternal(buildWhatsappUrl(parsed.phone, text));
        if (!opened.ok) throw new Error(`No se pudo abrir WhatsApp: ${opened.error}`);
      } else {
        const day = localDay(new Date(sale.created_at));
        await sharePdfToWhatsapp(`Factura-${sale.id}-${day}.pdf`, await invoicePdf(customer, settings), parsed.phone, `Factura #${sale.id}`);
      }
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
      pendingLabel="Preparando PDF…"
      disabled={sale.status !== 'completed'}
      title={sale.status !== 'completed' ? 'Solo se pueden enviar facturas de ventas completadas' : undefined}
      feedbackOptions={{ successMs: 8000 }}
      onAction={() => handleSend(false)}
    />
    <ActionButton
      className="btn"
      label="Enviar como texto"
      pendingLabel="Abriendo WhatsApp…"
      disabled={sale.status !== 'completed'}
      feedbackOptions={{ successMs: 8000 }}
      onAction={() => handleSend(true)}
    />
    </>
  );
}
