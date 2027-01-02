import { MoneyInput } from '../../components/ui/MoneyInput';
import { useBackToClose } from '../../hooks/useBackToClose';
import { playFeedback, primeFeedback } from '../../utils/actionFeedback';
import { newIdempotencyKey } from '../../utils/debts';
import { askConfirm } from '../../utils/askConfirm';
import { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { UndoSale } from '../../components/sales/UndoSale';
import { errorMessage } from '../../utils/audit';
import type { CreateSalePaymentDto, PaymentMethod, VariantWithProduct } from '../../types';
import { findByBarcode, searchVariants, getVariant } from '../../services/inventory.service';
import { SavedOnPhone } from '../../components/workers/SavedOnPhone';
import { PRODUCTS_CHANGED, getPcDecimals } from '../../services/mobileApp.service';
import { createSale } from '../../services/sales.service';
import { printSaleTicket } from '../../services/billing.service';
import { getCustomer } from '../../services/customers.service';
import { CustomerPicker, type CustomerRef } from '../../components/customers/CustomerPicker';
import { isMobileApp } from '../../utils/mobileMode';
import { notify } from '../../utils/notifications';
import { oversellQuestion } from '../../utils/oversell';
import { formatMoney, parseMoneyInput, minorToInput, moneyStep } from '../../utils/format';
import { actorField } from '../../utils/preferences';
import { useMobileLayout } from '../../utils/mobileMode';
import { getWorkerProfile } from '../../utils/workerProfile';
import { useStoreAssignments } from '../../context/StoreAssignments';
import { getAssignedStores } from '../../utils/routeStores';
import { getVariantSearchQuery } from '../../utils/variantSearch';
import {
  collectionPayments,
  computeCheckout,
  computeCollection,
  type CollectMode,
  retryFingerprint,
  addMilliToCart,
  cartAmountError,
  isFractionalLine,
  lineGross,
  lineMilli,
  type CartLine,
} from '../../utils/cart';
import { QuantityField } from '../../components/sales/QuantityField';
import { IntQuantityInput } from '../../components/sales/IntQuantityInput';
import { loadCartDraft, loadSaleAttempt, saveCartDraft, saveSaleAttempt } from '../../utils/cartDraft';
import { formatQty } from '../../utils/quantity';
import { PC_NO_FRACTIONS, qtyErrorMessage } from '../../utils/qtyMessages';
import { stockText, usesDecimalField } from '../../utils/quantityField';
import {
  addHeld,
  heldTotal,
  loadHeld,
  removeHeld,
  type HeldSale,
} from '../../utils/heldSales';
import { readStayInStore, writeStayInStore } from '../../utils/stayInStore';
import { colombiaDay } from '../../utils/liveDay';
import { StorePicker } from '../../components/sales/StorePicker';
import { StoreDebtPanel } from '../../components/sales/StoreDebt';
import { RepeatLastOrder } from '../../components/sales/RepeatLastOrder';
import { useStoreDebts } from '../../hooks/useStoreDebts';
import { ActionButton } from '../../components/ui/ActionButton';
import { ErrorBoundary } from '../../components/ui/ErrorBoundary';
import { useCapabilities } from '../../hooks/useCapabilities';
import { NO_CAPABILITIES } from '../../utils/pcCapabilities';
import { NO_FIADO_NOTICE } from '../../utils/pcCapabilities';
import './Sales.css';

function attributesLabel(attrs: Record<string, string>) {
  const entries = Object.entries(attrs || {});
  if (entries.length === 0) return '';
  return entries.map(([k, v]) => `${k}: ${v}`).join(', ');
}

const CATALOG_PAGE = 60;
const RESULTS_PAGE = 40;

function dueInDays(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export default function Sales() {
  const workerMobile = useMobileLayout();
  const phone = isMobileApp();
  // Sin `fiados` en el PC, el cobro solo ofrece «Pagado»: un fiado haría rechazar la jornada entera.
  const capabilities = useCapabilities();
  const canCredit = capabilities.fiados;
  // Venta fraccionada: solo en el celular, con la capacidad del PC y para variantes «Caja». Si no, todo como hoy.
  const fractionalOn = isMobileApp() && capabilities.fractionalSales;
  const [pcDecimals, setPcDecimals] = useState(0);
  const { assignments, stores } = useStoreAssignments();
  const assignedStores = useMemo(
    () => getAssignedStores(stores, assignments, getWorkerProfile().id),
    [stores, assignments],
  );
  const [selectedStoreId, setSelectedStoreId] = useState('');
  // La tienda del pedido a medio armar: se vuelve a elegir cuando cargan las tiendas, una sola vez.
  const draftStoreRef = useRef(phone ? loadCartDraft().storeId : undefined);
  // «Seguir en esta tienda» (feria/mostrador): tras vender no se vuelve al selector de tienda.
  const [stayInStore, setStayInStore] = useState(() => readStayInStore(colombiaDay(Date.now())));
  const storeDebts = useStoreDebts();
  // Desde la agenda: `/sales?store=<id>` deja elegida la tienda (una sola vez, cuando ya cargaron las tiendas).
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const agendaStore = searchParams.get('store');
  const agendaStoreApplied = useRef(false);
  useEffect(() => {
    if (!agendaStore || agendaStoreApplied.current) return;
    if (assignedStores.some(store => store.id === agendaStore)) {
      agendaStoreApplied.current = true;
      // Hay un pedido a medias de otra tienda: no se le pasa a esta.
      const draft = loadCartDraft();
      const other = draft.cart.length > 0 && draft.storeId && draft.storeId !== agendaStore
        ? assignedStores.find(store => store.id === draft.storeId) : undefined;
      if (other) {
        setError(`Tienes un pedido sin cobrar de ${other.name}. Cóbralo o vacía el carrito antes de venderle a otra tienda.`);
        return;
      }
      setSelectedStoreId(agendaStore);
    }
  }, [agendaStore, assignedStores]);
  /** Venta de paso, sin tienda ni cliente. */
  const [scanValue, setScanValue] = useState('');
  const [searchResults, setSearchResults] = useState<VariantWithProduct[]>([]);
  const [catalog, setCatalog] = useState<VariantWithProduct[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchedQuery, setSearchedQuery] = useState('');
  // Celular: el pedido a medio armar sobrevive al botón Atrás y a cambiar de pestaña.
  const [cart, setCart] = useState<CartLine[]>(() => (phone ? loadCartDraft().cart : []));
  const cartQuantities = useMemo(
    () => new Map(cart.map(line => [line.variant_id, line.quantity])),
    [cart],
  );
  // Lo que se ve en la ficha del catálogo: entero como siempre; en una fracción, «½», «1½», «0,375».
  const cartLabels = useMemo(
    () => new Map(cart.map(line => [line.variant_id, isFractionalLine(line) ? formatQty(lineMilli(line), { glyph: true }) : String(line.quantity)])),
    [cart],
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [heldSales, setHeldSales] = useState<HeldSale[]>([]);
  const [customer, setCustomer] = useState<CustomerRef | null>(() => (phone ? loadCartDraft().customer : null));
  const [heldReviewPending, setHeldReviewPending] = useState(false);
  const [heldReviewAcknowledged, setHeldReviewAcknowledged] = useState(false);
  const [heldReviewChanges, setHeldReviewChanges] = useState<string[]>([]);
  const [heldLineIssues, setHeldLineIssues] = useState<Record<number, string>>({});
  const [lastSaleId, setLastSaleId] = useState<number | null>(null);
  const [lastSaleStoreName, setLastSaleStoreName] = useState<string | null>(null);
  const [isCourtesy, setIsCourtesy] = useState(false);
  const [courtesyReason, setCourtesyReason] = useState('');
  const [cashReceivedInput, setCashReceivedInput] = useState('');
  // Celular: «Pagado» (por defecto) o «Fiado»; en Fiado, cuánto pagó ahora (mixto).
  const [collectMode, setCollectMode] = useState<CollectMode>(() => (isMobileApp() && loadCartDraft().collectMode) || 'paid');
  const [paidNowInput, setPaidNowInput] = useState(() => (isMobileApp() ? loadCartDraft().paidNow ?? '' : ''));
  // Mientras las capacidades no se han leído no se toca: si no, el fiado del borrador volvía como «Pagado».
  useEffect(() => {
    if (capabilities !== NO_CAPABILITIES && !canCredit && collectMode !== 'paid') setCollectMode('paid');
  }, [capabilities, canCredit, collectMode]);
  const [creditDueDate, setCreditDueDate] = useState(() => (isMobileApp() ? loadCartDraft().dueDate ?? '' : ''));
  const [autoPrint, setAutoPrint] = useState(() => {
    if (isMobileApp()) return false;
    try {
      return localStorage.getItem('pos.autoPrint') === 'true';
    } catch {
      return false;
    }
  });
  const [printError, setPrintError] = useState<string | null>(null);
  const [clearPending, setClearPending] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  useBackToClose(mobileCartOpen && isMobileApp(), () => setMobileCartOpen(false));
  // Listas largas: se dibujan por tandas (2.000 filas juntas hacen lenta la pantalla).
  const [catalogLimit, setCatalogLimit] = useState(CATALOG_PAGE);
  const [resultsLimit, setResultsLimit] = useState(RESULTS_PAGE);
  const pageRef = useRef<HTMLDivElement>(null);

  const [payments, setPayments] = useState<CreateSalePaymentDto[]>([
    { method: 'cash', amount: 0 },
  ]);

  const scanInputRef = useRef<HTMLInputElement>(null);
  const cashInputRef = useRef<HTMLInputElement>(null);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (phone) saveCartDraft({
      cart, customer, storeId: selectedStoreId || draftStoreRef.current,
      collectMode, paidNow: paidNowInput, dueDate: creditDueDate,
    });
  }, [phone, cart, customer, selectedStoreId, collectMode, paidNowInput, creditDueDate]);

  const attemptRef = useRef<{ fingerprint: string; key: string } | null>(phone ? loadSaleAttempt() : null);
  const searchRequestRef = useRef(0);
  const submittingRef = useRef(false);
  const resumingHeldRef = useRef(false);

  useEffect(() => {
    if (isMobileApp()) return;
    try {
      setHeldSales(loadHeld(window.localStorage));
    } catch (storageError) {
      setNotice(String(storageError));
    }
  }, []);

  // En el celular los productos se ven sin buscar; se recargan tras cada venta por el stock
  // y cuando la sincronización trae un inventario o ventas de otros.
  useEffect(() => {
    if (!phone) return undefined;
    const reload = () => {
      void searchVariants('')
        .then(setCatalog)
        .catch(catalogError => setError(String(catalogError)));
      // Con qué decimales redondea el PC una línea fraccionaria (los del último inventario; 0 = COP).
      void getPcDecimals().then(setPcDecimals).catch(() => undefined);
    };
    reload();
    window.addEventListener(PRODUCTS_CHANGED, reload);
    return () => window.removeEventListener(PRODUCTS_CHANGED, reload);
  }, [phone, lastSaleId]);

  // Los decimales del PC pueden llegar después de armar el carrito: las líneas fraccionarias se recalculan con ellos.
  useEffect(() => {
    setCart(lines => (lines.some(line => line.fractional && (line.decimals ?? 0) !== pcDecimals)
      ? lines.map(line => (line.fractional && (line.decimals ?? 0) !== pcDecimals ? { ...line, decimals: pcDecimals } : line))
      : lines));
  }, [pcDecimals]);

  // Una venta a medio armar toma las existencias y precios nuevos: se guarda con estos.
  useEffect(() => {
    if (!phone) return;
    const current = new Map(catalog.map(variant => [variant.id, variant]));
    const repriced = cart.some(line => (current.get(line.variant_id)?.price ?? line.unit_price) !== line.unit_price);
    setCart(lines => lines.map(line => {
      const variant = current.get(line.variant_id);
      return variant
        ? {
          ...line, stock: variant.stock, unit_price: variant.price,
          ...(variant.fractional !== undefined ? { fractional: variant.fractional } : {}),
          ...(variant.stock_milli !== undefined ? { stock_milli: variant.stock_milli } : {}),
        }
        : line;
    }));
    if (repriced) setNotice('Cambió el precio de un producto del carrito. Revisa el total antes de cobrar.');
  }, [catalog]); // solo al llegar productos nuevos

  useEffect(() => {
    const saved = draftStoreRef.current;
    const restore = assignedStores.some(store => store.id === saved) ? saved! : '';
    if (restore) draftStoreRef.current = undefined;
    setSelectedStoreId(current =>
      assignedStores.some(store => store.id === current)
        ? current
        : restore,
    );
  }, [assignedStores]);

  useEffect(() => {
    const query = getVariantSearchQuery(scanValue);
    const requestId = ++searchRequestRef.current;
    if (!query) {
      setSearchResults([]);
      setSearchLoading(false);
      setSearchedQuery('');
      return;
    }

    const timer = window.setTimeout(() => {
      setSearchLoading(true);
      setError(null);
      void searchVariants(query)
        .then(results => {
          if (requestId !== searchRequestRef.current) return;
          setSearchResults(results);
          setSearchedQuery(query);
        })
        .catch(searchError => {
          if (requestId !== searchRequestRef.current) return;
          setSearchResults([]);
          setSearchedQuery(query);
          setError(String(searchError));
        })
        .finally(() => {
          if (requestId === searchRequestRef.current) setSearchLoading(false);
        });
    }, 250);

    return () => {
      window.clearTimeout(timer);
      if (requestId === searchRequestRef.current) searchRequestRef.current += 1;
    };
  }, [scanValue]);

  const cashReceived =
    cashReceivedInput.trim() === '' ? null : parseMoneyInput(cashReceivedInput);
  const cashReceivedInvalid = cashReceivedInput.trim() !== '' && cashReceived === null;
  const selectedStore = assignedStores.find(store => store.id === selectedStoreId) ?? null;
  const checkout = computeCheckout({ lines: cart, payments, isCourtesyFlag: isCourtesy, cashReceived });
  const { subtotal, courtesyMode, total, oversold, hasInvalidDiscount } = checkout;
  const paidNowParsed = paidNowInput.trim() === '' ? 0 : parseMoneyInput(paidNowInput);
  const collection = computeCollection(total, collectMode, paidNowParsed);
  // Celular: no hay pagos por método ni efectivo recibido; el cobro lo decide `collection`.
  const remaining = phone ? 0 : checkout.remaining;
  const cashNet = phone ? 0 : checkout.cashNet;
  const cashShortage = phone ? false : checkout.cashShortage;
  const cashChange = phone ? null : checkout.cashChange;
  const heldIssuesRemain = cart.some((line) => heldLineIssues[line.variant_id] !== undefined);

  useEffect(() => {
    if (cashNet === 0 || courtesyMode) setCashReceivedInput('');
  }, [cashNet, courtesyMode]);

  function scrollToTop() {
    const scroller = pageRef.current?.closest('.mobile-layout__main');
    if (scroller && typeof scroller.scrollTo === 'function') scroller.scrollTo(0, 0);
  }

  // El aviso de venta hecha o de error sale arriba, y el botón de cobrar está abajo.
  useEffect(() => { if (lastSaleId) scrollToTop(); }, [lastSaleId]);
  useEffect(() => { if (error) scrollToTop(); }, [error]);

  // Con una o dos letras se filtra lo que ya está en pantalla, sin esperar a la búsqueda.
  const plain = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  const typed = plain(scanValue.trim());
  const shownCatalog = typed ? catalog.filter(variant => plain(variant.product_name ?? '').includes(typed)) : catalog;

  function addToCart(v: VariantWithProduct, keepSearch = false) {
    if (resumingHeldRef.current) {
      setNotice('Espera a que termine la validación de la venta en espera.');
      return;
    }
    setNotice(null);
    setHeldLineIssues((prev) => {
      if (prev[v.id] === undefined) return prev;
      const next = { ...prev };
      delete next[v.id];
      return next;
    });
    // Se suma en milésimas y se fusiona por variante (0,5 + 0,5 = 1 antes de calcular el importe).
    setCart((prev) => addMilliToCart(prev, {
      variant_id: v.id,
      product_name: v.product_name,
      attributes: v.attributes,
      unit_price: v.price,
      quantity: 1,
      discount: 0,
      stock: v.stock,
      ...(v.fractional ? { fractional: true } : {}),
      ...(v.stock_milli !== undefined && v.fractional ? { stock_milli: v.stock_milli } : {}),
      ...(v.fractional && pcDecimals !== 0 ? { decimals: pcDecimals } : {}),
    }, 1000));
    // Con el botón «Agregar» de un resultado, la lista se queda para ver la confirmación y seguir agregando.
    if (!keepSearch) {
      setSearchResults([]);
      setSearchedQuery('');
      setSearchLoading(false);
      setScanValue('');
    }
    // En el celular, enfocar abriría el teclado después de cada producto.
    if (!phone) scanInputRef.current?.focus();
  }

  async function handleScanSubmit(e: React.FormEvent) {
    e.preventDefault();
    setNotice(null);
    const query = scanValue.trim();
    if (!query) return;
    setError(null);

    try {
      // Primero intenta como código de barras exacto
      const variant = await findByBarcode(query);
      addToCart(variant);
    } catch {
      if (!getVariantSearchQuery(query)) {
        setNotice('Escribe al menos 3 caracteres para buscar un producto.');
        return;
      }
      try {
        const results = await searchVariants(query);
        setSearchedQuery(query);
        setSearchResults(results);
        if (results.length === 0) {
          setNotice(`No se encontraron opciones para «${query}»`);
        } else {
          setNotice('Elige una opción para agregarla al carrito.');
        }
      } catch (e2) {
        setError(String(e2));
      }
    }
  }

  function updateQuantity(variantId: number, quantity: number) {
    setCart((prev) =>
      prev.map((l) =>
        l.variant_id === variantId ? { ...l, quantity: Math.max(1, quantity) } : l
      )
    );
  }

  /** El campo decimal cambió la línea (cantidad fraccionaria o entera ya normalizada). */
  function replaceLine(next: CartLine) {
    setCart((prev) => prev.map((l) => (l.variant_id === next.variant_id ? next : l)));
  }

  function updateDiscount(variantId: number, pesos: string) {
    const cents = pesos.trim() === '' ? 0 : parseMoneyInput(pesos);
    if (cents === null) return;
    setCart((prev) =>
      prev.map((l) => (l.variant_id === variantId ? { ...l, discount: cents } : l))
    );
  }

  function removeLine(variantId: number) {
    if (heldLineIssues[variantId] !== undefined) setError(null);
    setCart((prev) => prev.filter((l) => l.variant_id !== variantId));
    setHeldLineIssues((prev) => {
      if (prev[variantId] === undefined) return prev;
      const next = { ...prev };
      delete next[variantId];
      return next;
    });
  }

  function updatePaymentMethod(index: number, method: PaymentMethod) {
    setPayments((prev) => prev.map((p, i) => (i === index ? { ...p, method } : p)));
  }

  function updatePaymentAmount(index: number, pesos: string) {
    const cents = pesos.trim() === '' ? 0 : parseMoneyInput(pesos);
    if (cents === null) return;
    setPayments((prev) => prev.map((p, i) => (i === index ? { ...p, amount: cents } : p)));
  }

  function addPaymentLine() {
    setPayments((prev) => [...prev, { method: 'card', amount: 0 }]);
  }

  function removePaymentLine(index: number) {
    setPayments((prev) => prev.filter((_, i) => i !== index));
  }

  const clearCurrentCart = useCallback(() => {
    attemptRef.current = null;
    saveSaleAttempt(null);
    setCart([]);
    setCustomer(null);
    setPayments([{ method: 'cash', amount: 0 }]);
    setCashReceivedInput('');
    setCollectMode('paid');
    setPaidNowInput('');
    setCreditDueDate('');
    setIsCourtesy(false);
    setCourtesyReason('');
    setHeldReviewPending(false);
    setHeldReviewAcknowledged(false);
    setHeldReviewChanges([]);
    setHeldLineIssues({});
  }, []);

  function saveCurrentCart() {
    try {
      const result = addHeld(window.localStorage, {
        session_id: null,
        is_courtesy: isCourtesy,
        courtesy_reason: courtesyReason,
        customer,
        lines: cart,
      });
      if (!result.ok || !result.list) {
        setNotice(result.error ?? 'No se pudo guardar la venta en espera.');
        return;
      }
      setHeldSales(result.list);
      clearCurrentCart();
      setNotice('Carrito guardado en espera. No se registró la venta.');
      scanInputRef.current?.focus();
    } catch (storageError) {
      setNotice(`No se pudo guardar la venta en espera: ${String(storageError)}`);
    }
  }

  function discardHeldSale(id: string) {
    try {
      const result = removeHeld(window.localStorage, id);
      if (!result.ok || !result.list) {
        setNotice(result.error ?? 'No se pudo descartar la venta en espera.');
        return;
      }
      setHeldSales(result.list);
      setNotice('Venta en espera descartada.');
    } catch (storageError) {
      setNotice(`No se pudo descartar la venta en espera: ${String(storageError)}`);
    }
  }

  async function resumeHeldSale(entry: HeldSale): Promise<string | { message: string; failed: boolean }> {
    if (resumingHeldRef.current) return { message: 'Ya se está retomando otra venta.', failed: true };
    if (cart.length > 0) {
      setNotice('Vacía el carrito antes de retomar una venta en espera');
      return { message: 'Vacía el carrito antes de retomar una venta en espera', failed: true };
    }

    resumingHeldRef.current = true;
    try {
      const refreshedLines: CartLine[] = [];
      const changes: string[] = [];
      const issues: Record<number, string> = {};
      let refreshedCustomer: CustomerRef | null = entry.customer ?? null;
      if (entry.customer) {
        try {
          const activeCustomer = await getCustomer(entry.customer.id);
          if (!activeCustomer.is_active) {
            throw new Error('El cliente guardado está desactivado');
          }
          refreshedCustomer = {
            id: activeCustomer.id,
            name: activeCustomer.name,
            document:
              activeCustomer.document_type && activeCustomer.document_number
                ? `${activeCustomer.document_type} ${activeCustomer.document_number}`
                : null,
          };
          if (refreshedCustomer.name !== entry.customer.name) {
            changes.push(`Cliente: ${entry.customer.name} → ${refreshedCustomer.name}`);
          }
        } catch (customerError) {
          refreshedCustomer = null;
          changes.push(`Cliente sin asignar: no se pudo revalidar (${String(customerError)}).`);
        }
      }
      for (const line of entry.lines) {
        try {
          const fresh = await getVariant(line.variant_id);
          refreshedLines.push({
            ...line,
            attributes: fresh.attributes,
            unit_price: fresh.price,
            stock: fresh.stock,
            ...(fresh.fractional !== undefined ? { fractional: fresh.fractional } : {}),
            ...(fresh.stock_milli !== undefined ? { stock_milli: fresh.stock_milli } : {}),
          });
          if (fresh.price !== line.unit_price) {
            changes.push(
              `${line.product_name}: ${formatMoney(line.unit_price)} -> ${formatMoney(fresh.price)}`
            );
          }
          if (fresh.stock !== line.stock) {
            changes.push(`${line.product_name}: stock ${line.stock} -> ${fresh.stock}`);
          }
          if (!fresh.is_active) {
            issues[line.variant_id] =
              `${line.product_name}: la variante está inactiva. Elimínala o revísala antes de confirmar.`;
          }
        } catch (lookupError) {
          refreshedLines.push(line);
          issues[line.variant_id] =
            `${line.product_name}: no se pudo validar la variante (${String(lookupError)}). Elimínala o revísala antes de confirmar.`;
        }
      }

      setCart(refreshedLines);
      setCustomer(refreshedCustomer);
      setPayments([{ method: 'cash', amount: 0 }]);
      setCashReceivedInput('');
      setCollectMode('paid');
      setPaidNowInput('');
      setCreditDueDate('');
      setIsCourtesy(entry.is_courtesy);
      setCourtesyReason(entry.courtesy_reason);
      setHeldLineIssues(issues);
      setHeldReviewPending(true);
      setHeldReviewAcknowledged(false);
      setHeldReviewChanges(
        changes.length > 0
          ? changes
          : ['Precios sin cambios; revisa disponibilidad, cantidades y descuentos antes de confirmar.']
      );
      setError(
        Object.keys(issues).length > 0
          ? 'Hay productos que requieren revisión antes de confirmar.'
          : null
      );
      setNotice('Venta en espera cargada. Revisa los cambios y vuelve a armar los pagos.');

      try {
        const result = removeHeld(window.localStorage, entry.id);
        if (result.ok && result.list) {
          setHeldSales(result.list);
        } else {
          setNotice(
            `${result.error ?? 'No se pudo quitar la venta en espera del almacenamiento.'} El carrito ya está cargado.`
          );
        }
      } catch (storageError) {
        setNotice(
          `No se pudo quitar la venta en espera del almacenamiento: ${String(storageError)}. El carrito ya está cargado.`
        );
      }
      // El botón desaparece al retomar (sale de la lista): el sonido se da aquí.
      playFeedback('success');
      return `Venta en espera cargada: ${entry.lines.length} producto(s)`;
    } finally {
      resumingHeldRef.current = false;
    }
  }

  async function detectPriceChanges(): Promise<string[]> {
    const changes: string[] = [];
    for (const line of cart) {
      const fresh = await getVariant(line.variant_id);
      if (fresh.price !== line.unit_price) {
        changes.push(
          `${line.product_name}: ${formatMoney(line.unit_price)} → ${formatMoney(fresh.price)}`
        );
        setCart((prev) =>
          prev.map((l) =>
            l.variant_id === line.variant_id ? { ...l, unit_price: fresh.price } : l
          )
        );
      }
    }
    return changes;
  }

  function fillRemainingOnFirstPayment() {
    setPayments((prev) => {
      if (prev.length === 0) return prev;
      const [first, ...rest] = prev;
      return [{ ...first, amount: total }, ...rest];
    });
  }

  const resetSale = useCallback(() => {
    clearCurrentCart();
    setLastSaleId(null);
    setLastSaleStoreName(null);
    setError(null);
    setPrintError(null);
    setClearPending(false);
    if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
  }, [clearCurrentCart]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'F2') {
        event.preventDefault();
        scanInputRef.current?.focus();
      } else if (event.key === 'F4' && !phone && cashNet > 0 && !courtesyMode) {
        event.preventDefault();
        cashInputRef.current?.focus();
      } else if (event.key === 'F9' && confirmButtonRef.current && !confirmButtonRef.current.disabled) {
        event.preventDefault();
        confirmButtonRef.current.click();
      } else if (event.key === 'Escape') {
        setSearchResults([]);
        setNotice(null);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cashNet, courtesyMode]);

  useEffect(
    () => () => {
      if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    },
    []
  );

  function requestClearCart() {
    if (!clearPending) {
      setClearPending(true);
      clearTimerRef.current = setTimeout(() => setClearPending(false), 3000);
      return;
    }
    clearCurrentCart();
    setNotice(null);
    setClearPending(false);
    if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
  }

  async function handleConfirmSale() {
    if (submittingRef.current) return;
    primeFeedback();
    setError(null);

    if (workerMobile && courtesyMode) {
      setError('Las ventas de cortesía requieren autorización del responsable.');
      return;
    }
    if (hasInvalidDiscount) {
      setError('El descuento de una línea no puede superar su importe');
      return;
    }
    if (heldReviewPending && !heldReviewAcknowledged) {
      setError('Revisa la venta retomada antes de confirmar');
      return;
    }
    if (heldIssuesRemain) {
      setError('Revisa o elimina los productos marcados antes de confirmar');
      return;
    }
    if (cart.length === 0) {
      setError('Agrega al menos un producto al carrito');
      return;
    }
    if (phone && !selectedStore) {
      setError('Escoge el cliente (tienda) para registrar la venta.');
      return;
    }
    // Una fracción (p. ej. de una venta en espera) no se cobra si el PC dejó de declarar `fractionalSales`.
    if (cart.some(isFractionalLine) && !fractionalOn) {
      setError(PC_NO_FRACTIONS);
      return;
    }
    const amountProblem = cartAmountError(cart);
    if (amountProblem) {
      setError(`${amountProblem.line.product_name}: ${qtyErrorMessage(amountProblem.code)}`);
      return;
    }
    submittingRef.current = true;
    setConfirming(true);
    try {
      const priceChanges = await detectPriceChanges();
      if (priceChanges.length > 0) {
        setError(
          `Los precios cambiaron: ${priceChanges.join('; ')}. Revisa el total y los pagos.`
        );
        return;
      }
      if (phone && !courtesyMode && collection.error) {
        setError(collection.error);
        return;
      }
      if (!courtesyMode && remaining !== 0) {
        setError(
          remaining > 0
            ? `Faltan ${formatMoney(remaining)} por cubrir en los pagos`
            : `Los pagos exceden el total en ${formatMoney(-remaining)}`
        );
        return;
      }
      if (!courtesyMode && cashShortage) {
        setError(`El efectivo recibido es menor al efectivo por cubrir (${formatMoney(cashNet)})`);
        return;
      }
      if (!courtesyMode && cashReceivedInvalid) {
        setError('Ingresa un valor válido para el efectivo recibido');
        return;
      }
      const trimmedCourtesyReason = courtesyReason.trim();
      if (courtesyMode && !trimmedCourtesyReason) {
        setError('Escribe el motivo de la venta de cortesía');
        return;
      }

      const payload = {
        items: cart.map((l) => ({
          variant_id: l.variant_id,
          quantity: l.quantity,
          ...(l.qty_milli !== undefined ? { qty_milli: l.qty_milli } : {}),
          discount: l.discount || null,
        })),
        discount: courtesyMode ? subtotal : null,
        payments: courtesyMode
          ? []
          : phone ? collectionPayments(collection) : payments.filter((p) => p.amount > 0),
        ...(phone && !courtesyMode
          ? {
              payment_mode: collection.paymentMode,
              paid_amount: collection.paidAmount,
              ...(collection.creditAmount > 0
                ? { credit: collectMode === 'delivery'
                    ? { amount: collection.creditAmount, due_date: null, on_delivery: true }
                    : { amount: collection.creditAmount, due_date: creditDueDate || null } }
                : {}),
            }
          : {}),
        ...(phone || cashReceived === null || courtesyMode ? {} : { cash_received: cashReceived }),
        courtesy_reason: courtesyMode ? trimmedCourtesyReason : null,
        customer_id: customer?.id ?? null,
        ...(workerMobile
          ? { created_by: getWorkerProfile().name }
          : actorField('created_by')),
      };
      // En el celular se puede vender sin existencias, preguntando antes.
      let allowOversell = false;
      if (phone && oversold) {
        const question = oversellQuestion(cart);
        if (question) {
          if (!(await askConfirm(question, 'Vender así'))) return;
          allowOversell = true;
        }
      }
      const fingerprint = retryFingerprint(payload);
      if (attemptRef.current?.fingerprint !== fingerprint) {
        attemptRef.current = { fingerprint, key: newIdempotencyKey() };
      }
      if (phone) saveSaleAttempt(attemptRef.current);

      const attempt = attemptRef.current;
      const sale = await createSale(
        { ...payload, idempotency_key: attempt.key, ...(allowOversell ? { allow_oversell: true } : {}) },
        phone ? selectedStore?.id ?? null : null,
      );
      attemptRef.current = null;
      // Ya está guardada: el pedido se borra aquí mismo, aunque se haya salido de la pantalla.
      if (phone) {
        saveCartDraft({ cart: [], customer: null });
        saveSaleAttempt(null);
      }
      setLastSaleId(sale.id);
      playFeedback('success');
      if (phone) notify(`Venta registrada: ${formatMoney(sale.total)}${selectedStore ? ` en ${selectedStore.name}` : ''}`);
      setLastSaleStoreName(phone ? selectedStore?.name ?? null : null);
      setMobileCartOpen(false);
      setPrintError(null);
      clearCurrentCart();
      // La siguiente venta vuelve a preguntar el lugar, salvo con «Seguir en esta tienda».
      if (!stayInStore) setSelectedStoreId('');
      if (autoPrint) {
        try {
          await printSaleTicket(sale.id);
        } catch (e) {
          setPrintError(`Venta #${sale.id} registrada, pero no se pudo imprimir: ${errorMessage(e)}`);
        }
      }
    } catch (e) {
      setError(errorMessage(e));
      scrollToTop();
      playFeedback('error');
    } finally {
      submittingRef.current = false;
      setConfirming(false);
    }
  }

  const selectedNote = assignedStores.find(store => store.id === selectedStoreId)?.notes;

  if (phone && !selectedStore) {
    return (
      <div ref={pageRef} className="sales-page sales-where">
        {lastSaleId && (
          <div className="sales-success">
            Venta #{lastSaleId} registrada{lastSaleStoreName ? ` en ${lastSaleStoreName}` : ''}.
            <SavedOnPhone />
            <UndoSale saleId={lastSaleId} onGuide={() => navigate('/sales-history')} />
          </div>
        )}
        <h1>¿A qué lugar vas a hacer la venta?</h1>
        {assignedStores.length > 0 && (
          <StorePicker stores={assignedStores} workerId={getWorkerProfile().id} onSelect={setSelectedStoreId} />
        )}
        {assignedStores.length === 0 && <p>No tienes tiendas. Créala en Visitas para que la venta quede a su nombre.</p>}
      </div>
    );
  }

  return (
    <div ref={pageRef} className={`sales-page${cart.length > 0 ? ' sales-page--cart' : ''}${mobileCartOpen ? ' sales-page--cart-open' : ''}`}>
      <header className="sales-page-heading">
        {!phone && <span className="sales-page-eyebrow">VENTA EN RUTA</span>}
        <h1>Ventas</h1>
        {!phone && <p>Busca los productos y prepara el pedido de tu tienda.</p>}
      </header>
      {!phone && <p className="sales-shortcuts">Atajos: F2 escáner · F9 confirmar · Esc cerrar aviso</p>}
      {error && <div className="form-error">{error}</div>}
      {printError && !lastSaleId && <div className="form-error">{printError}</div>}
      {notice && <div className="sales-meta">{notice}</div>}
      {heldReviewPending && (
        <div className="sales-held-review">
          <strong>Resumen de revalidación</strong>
          <ul>
            {heldReviewChanges.map((change) => <li key={change}>{change}</li>)}
          </ul>
          <label>
            <input
              type="checkbox"
              checked={heldReviewAcknowledged}
              onChange={(event) => {
                setHeldReviewAcknowledged(event.target.checked);
                if (event.target.checked) setError(null);
              }}
            />
            Revisé los cambios, productos, cantidades y descuentos.
          </label>
        </div>
      )}

      {lastSaleId && (
        <div className="sales-success">
          Venta #{lastSaleId} registrada correctamente{lastSaleStoreName ? ` en ${lastSaleStoreName}` : ''}.
          {phone && <SavedOnPhone />}
          {phone && <UndoSale saleId={lastSaleId} onGuide={() => navigate('/sales-history')} />}
          {printError && <div className="sales-print-error">{printError}</div>}
          {!isMobileApp() && <ActionButton
            className="btn"
            label="Imprimir ticket"
            pendingLabel="Imprimiendo…"
            inlineMessage={false}
            onAction={async () => {
              try {
                setPrintError(null);
                await printSaleTicket(lastSaleId);
                return `Ticket de la venta #${lastSaleId} enviado a la impresora`;
              } catch (e) {
                const message = `Venta #${lastSaleId} registrada, pero no se pudo imprimir: ${errorMessage(e)}`;
                setPrintError(message);
                return { message, failed: true };
              }
            }}
          />}
          {/* Con otro pedido ya armado, el botón solo quita el aviso: no vacía el carrito. */}
          <button className="btn" onClick={cart.length > 0 ? () => { setLastSaleId(null); setLastSaleStoreName(null); } : resetSale}>
            Nueva venta
          </button>
        </div>
      )}

      {/* Las clases --cart y --catalog repiten lo que harían con :has() las WebView nuevas. */}
      <div className={`sales-card sales-browse${phone && scanValue.trim().length < 3 ? ' sales-card--catalog' : ''}`}>
        {phone && (
          <div className="sales-store-picker">
            <span>Vendiendo en</span>
            <button type="button" className="sales-store-current" disabled={confirming}
              onClick={() => setSelectedStoreId('')}>
              <strong>{selectedStore?.name}</strong>
              <em>Cambiar</em>
            </button>
            {selectedNote && <small className="store-note">{selectedNote}</small>}
            <StoreDebtPanel debt={storeDebts.get(selectedStoreId)} />
            <ActionButton
              className={`sales-stay-toggle${stayInStore ? ' sales-stay-toggle--on' : ''}`}
              aria-pressed={stayInStore}
              label={stayInStore ? '✓ Seguir en esta tienda (activo)' : 'Seguir en esta tienda después de vender'}
              pendingLabel="Cambiando…"
              inlineMessage={false}
              disabled={confirming}
              onAction={() => {
                const next = !stayInStore;
                writeStayInStore(colombiaDay(Date.now()), next);
                setStayInStore(next);
                return next ? 'Después de cada venta seguirás en esta tienda' : 'Después de vender volverás a escoger la tienda';
              }}
            />
            <RepeatLastOrder storeId={selectedStoreId} catalog={catalog} cartEmpty={cart.length === 0} refreshKey={lastSaleId} onApply={setCart} fractionalOn={fractionalOn} decimals={pcDecimals} />
          </div>
        )}
        {!phone && (
          <div className="sales-search-heading">
            <strong>Agregar productos</strong>
            <span>Busca por nombre, SKU o código y elige una opción.</span>
          </div>
        )}
        <form onSubmit={handleScanSubmit} className="sales-scan-form">
          <input
            ref={scanInputRef}
            className="form-input"
            type="text"
            autoFocus={!phone}
            aria-label="Buscar producto"
            placeholder={phone ? 'Buscar producto…' : 'Nombre, SKU o código (3+ caracteres)'}
            value={scanValue}
            onFocus={e => e.target.select()}
            onChange={(e) => {
              setResultsLimit(RESULTS_PAGE);
              setScanValue(e.target.value);
              setSearchResults([]);
              setSearchedQuery('');
              setSearchLoading(false);
              setError(null);
              setNotice(null);
            }}
          />
          <button type="submit" className="btn btn-primary">
            Buscar
          </button>
        </form>

        {!phone && scanValue.trim().length > 0 && scanValue.trim().length < 3 && (
          <p className="sales-search-hint" role="status">Escribe 3 caracteres para ver opciones.</p>
        )}
        {searchLoading && <p className="sales-search-hint" role="status">Buscando productos…</p>}
        {searchResults.length > 0 && (
          <ErrorBoundary label="los resultados de la búsqueda" resetKey={scanValue}>
            <ul className="sales-search-results" aria-label="Opciones de productos">
              {searchResults.slice(0, resultsLimit).map((v) => {
                const inCart = cartLabels.get(v.id);
                const name = v.product_name ?? 'Producto sin nombre';
                return (
                  <li key={v.id}>
                    <div className="sales-result">
                      <span className="sales-result-info">
                        <strong>{name}</strong>
                        {attributesLabel(v.attributes) && (
                          <small>{attributesLabel(v.attributes)}</small>
                        )}
                        {(v.sku || v.barcode) && (
                          <small>{[v.sku && `SKU ${v.sku}`, v.barcode && `Código ${v.barcode}`]
                            .filter(Boolean)
                            .join(' · ')}</small>
                        )}
                        <small>{formatMoney(v.price)} · stock {v.stock}{inCart ? ` · en el carrito: ${inCart}` : ''}</small>
                      </span>
                      {/* Un toque suma 1; el botón queda ocupado un instante, así un doble toque no suma dos veces. */}
                      <ActionButton
                        className="btn btn-primary sales-result-add"
                        label="Agregar"
                        pendingLabel="Agregando…"
                        aria-label={`Agregar ${name}`}
                        inlineMessage={false}
                        feedbackOptions={{ minMs: 250, successMs: 1500 }}
                        onAction={() => {
                          addToCart(v, true);
                          return `${name} agregado`;
                        }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
            {searchResults.length > resultsLimit && (
              <button type="button" className="btn sales-more" onClick={() => setResultsLimit(limit => limit + RESULTS_PAGE)}>
                Mostrar más ({searchResults.length - resultsLimit} restantes)
              </button>
            )}
          </ErrorBoundary>
        )}
        {searchedQuery.length >= 3
          && searchedQuery === scanValue.trim()
          && !searchLoading
          && searchResults.length === 0
          && !notice && (
          <p className="sales-search-hint" role="status">No se encontraron productos con ese texto.</p>
        )}
        {phone && scanValue.trim() === '' && catalog.length === 0 && (
          <p className="sales-search-hint" role="status">Aún no hay productos. Aparecen solos cuando el PC del negocio publique el inventario.</p>
        )}
        {phone && scanValue.trim().length < 3 && (
          <ErrorBoundary label="la lista de productos">
          {typed !== '' && shownCatalog.length === 0 && (
            <p className="sales-catalog-empty">Sin coincidencias. Escribe 3 letras para buscar en todo.</p>
          )}
          <ul className="sales-catalog" aria-label="Productos">
            {shownCatalog.slice(0, catalogLimit).map(variant => {
              const inCart = cartQuantities.get(variant.id) ?? 0;
              return (
                <li key={variant.id}>
                  <button
                    type="button"
                    className={inCart > 0 ? 'is-in-cart' : ''}
                    onClick={() => addToCart(variant, typed !== '')}
                    disabled={!phone && variant.stock <= 0}
                  >
                    <span className="m-avatar" data-tone={variant.id % 5} aria-hidden="true">
                      {(variant.product_name ?? '').charAt(0).toLocaleUpperCase() || '?'}
                    </span>
                    <span className="sales-catalog-info">
                      <strong>{variant.product_name ?? 'Producto sin nombre'}</strong>
                      <small>{variant.stock > 0 || (fractionalOn && variant.fractional && (variant.stock_milli ?? 0) > 0)
                        ? `${fractionalOn && variant.fractional && variant.stock_milli !== undefined ? formatQty(variant.stock_milli, { glyph: true }) : variant.stock} disponibles`
                        : 'Agotado'}</small>
                    </span>
                    <span className="sales-catalog-price">{formatMoney(variant.price)}</span>
                    <span className="sales-catalog-add" aria-label={inCart > 0 ? `${cartLabels.get(variant.id)} en el carrito` : 'Agregar'}>
                      {inCart > 0 ? cartLabels.get(variant.id) : '+'}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {shownCatalog.length > catalogLimit && (
            <button type="button" className="btn sales-more" onClick={() => setCatalogLimit(limit => limit + CATALOG_PAGE)}>
              Mostrar más productos ({shownCatalog.length - catalogLimit} restantes) · o escribe arriba para buscar
            </button>
          )}
          </ErrorBoundary>
        )}
      </div>

      {cart.length > 0 && !mobileCartOpen && (
        <button
          className="sales-mobile-cart-trigger"
          type="button"
          onClick={() => { setMobileCartOpen(true); scrollToTop(); }}
        >
          <span>Ver carrito · {cart.length}</span>
          <strong>{formatMoney(total)}</strong>
        </button>
      )}

      {!isMobileApp() && <div className="sales-card sales-held-section">
        <h2>Ventas en espera ({heldSales.length}/5) - no están registradas ni reservan stock</h2>
        {heldSales.length === 0 ? (
          <p className="sales-meta">No hay ventas en espera en esta terminal.</p>
        ) : (
          <ul className="sales-held-list">
            {heldSales.map((entry) => (
              <li className="sales-held-item" key={entry.id}>
                <div className="sales-held-info">
                  <strong>
                    {new Date(entry.saved_at).toLocaleTimeString('es-CO', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </strong>
                  <span>{entry.lines.length} líneas</span>
                  <span>{formatMoney(heldTotal(entry))}</span>
                </div>
                <div className="sales-held-actions">
                  <ActionButton
                    className="btn"
                    label="Retomar"
                    pendingLabel="Retomando…"
                    inlineMessage={false}
                    onAction={() => resumeHeldSale(entry)}
                  />
                  <button
                    className="btn btn-danger"
                    type="button"
                    onClick={() => discardHeldSale(entry.id)}
                  >
                    Descartar
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>}

      <div className={`sales-mobile-cart${mobileCartOpen ? ' is-open' : ''}`}>
        <ErrorBoundary label="el carrito" resetKey={cart.length}>
        <div className="sales-mobile-cart-header">
          <strong>{cart.length} producto{cart.length === 1 ? '' : 's'} · {formatMoney(total)}</strong>
          <button type="button" className="btn" onClick={() => setMobileCartOpen(false)}>
            Seguir vendiendo
          </button>
        </div>
      <div className="sales-card">
        <div className="sales-cart-heading">
          <h2>Carrito</h2>
          {cart.length > 0 && (
            <div className="sales-held-actions">
              {!isMobileApp() && <button
                className="btn"
                type="button"
                onClick={saveCurrentCart}
              >
                Guardar en espera
              </button>}
              <button className="btn" type="button" onClick={requestClearCart}>
                {clearPending ? '¿Seguro?' : 'Vaciar carrito'}
              </button>
            </div>
          )}
        </div>
        <div className="form-field">
          {!workerMobile && (
            <>
              <label>Cliente (opcional)</label>
              <CustomerPicker value={customer} onChange={setCustomer} disabled={confirming} />
            </>
          )}
        </div>
        {cart.length === 0 ? (
          <p className="sales-meta">Sin productos todavía.</p>
        ) : (
          <table className="sales-table">
            <thead>
              <tr>
                <th>Producto</th>
                <th>Precio unit.</th>
                <th>Cant.</th>
                {!workerMobile && <th>Descuento</th>}
                <th>Subtotal</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {cart.map((line) => (
                <tr key={line.variant_id}>
                  <td data-label="Producto" className={lineMilli(line) > (line.stock_milli ?? line.stock * 1000) ? 'sales-stock-warn' : undefined}>
                    {line.product_name}
                    {attributesLabel(line.attributes) && (
                      <div className="sales-line-attrs">{attributesLabel(line.attributes)}</div>
                    )}
                    {(!phone || lineMilli(line) > (line.stock_milli ?? line.stock * 1000)) && <div className="sales-line-attrs">Stock: {stockText(line, fractionalOn)}</div>}
                    {isFractionalLine(line) && !fractionalOn && (
                      <div className="sales-held-line-issue">Pendiente: el PC no admite fracciones. Cambia la cantidad a unidades enteras o quita el producto.</div>
                    )}
                    {heldLineIssues[line.variant_id] && (
                      <div className="sales-held-line-issue">
                        {heldLineIssues[line.variant_id]}
                        <button
                          type="button"
                          className="btn btn-danger"
                          onClick={() => removeLine(line.variant_id)}
                        >
                          Eliminar producto
                        </button>
                      </div>
                    )}
                  </td>
                  <td data-label="Precio unit.">{formatMoney(line.unit_price)}</td>
                  <td data-label="Cantidad">
                    {usesDecimalField(line, fractionalOn) ? (
                      <QuantityField line={line} onChange={replaceLine} />
                    ) : (
                    <div className="sales-quantity-controls">
                      <button type="button" className="btn" aria-label="Disminuir cantidad"
                        onClick={() => updateQuantity(line.variant_id, line.quantity - 1)}>−</button>
                      <IntQuantityInput
                        className="form-input sales-qty-input"
                        value={line.quantity}
                        onValue={(quantity) => updateQuantity(line.variant_id, quantity)}
                      />
                      <button type="button" className="btn" aria-label="Aumentar cantidad"
                        onClick={() => updateQuantity(line.variant_id, line.quantity + 1)}>+</button>
                    </div>
                    )}
                  </td>
                  {!workerMobile && (
                    <td data-label="Descuento">
                      <input
                        className="form-input sales-qty-input"
                        type="number"
                        min={0}
                        step={moneyStep()}
                        value={minorToInput(line.discount)}
                        onChange={(e) => updateDiscount(line.variant_id, e.target.value)}
                      />
                    </td>
                  )}
                  <td data-label="Subtotal">{formatMoney(lineGross(line) - line.discount)}</td>
                  <td data-label="Quitar">
                    <button
                      className="btn btn-danger sales-remove-btn"
                      aria-label={`Quitar ${line.product_name}`}
                      onClick={() => removeLine(line.variant_id)}
                    >
                      ✕
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {cart.length > 0 && (
        <div className="sales-card">
          <h2>Pago</h2>
          {!isMobileApp() && <label className="sales-auto-print">
            <input
              type="checkbox"
              checked={autoPrint}
              onChange={(event) => {
                setAutoPrint(event.target.checked);
                try {
                  localStorage.setItem('pos.autoPrint', String(event.target.checked));
                } catch (e) {
                  setPrintError(`No se pudo guardar la preferencia de impresión: ${errorMessage(e)}`);
                }
              }}
            />
            Imprimir al confirmar
          </label>}
          {!workerMobile && (
            <>
              <label className="sales-courtesy-toggle">
                <input
                  type="checkbox"
                  checked={courtesyMode}
                  disabled={subtotal === 0}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setIsCourtesy(checked);
                    setPayments(checked ? [] : [{ method: 'cash', amount: 0 }]);
                  }}
                />
                Venta de cortesía (total $0)
              </label>
              {courtesyMode && (
                <div className="form-field">
                  <label htmlFor="courtesy-reason">Motivo de la cortesía</label>
                  <textarea
                    id="courtesy-reason"
                    className="form-input sales-courtesy-reason"
                    maxLength={200}
                    value={courtesyReason}
                    onChange={(e) => setCourtesyReason(e.target.value)}
                  />
                  <span className="sales-meta">{courtesyReason.length}/200</span>
                </div>
              )}
            </>
          )}
          <div className="sales-total-row">
            <span>Total a pagar</span>
            <span className="sales-total-value">{formatMoney(total)}</span>
          </div>

          {phone && !courtesyMode && (
            <div className="sales-collect">
              <div className="sales-collect-modes" role="group" aria-label="Cobro">
                <button type="button" aria-pressed={collectMode === 'paid'} onClick={() => setCollectMode('paid')}>
                  Pagado
                </button>
                {canCredit && (
                  <button type="button" aria-pressed={collectMode === 'credit'} onClick={() => setCollectMode('credit')}>
                    Fiado
                  </button>
                )}
                {canCredit && (
                  <button type="button" aria-pressed={collectMode === 'delivery'} onClick={() => setCollectMode('delivery')}>
                    Al entregar
                  </button>
                )}
              </div>
              {!canCredit && <p className="sales-meta" role="status" data-testid="no-fiado-notice">{NO_FIADO_NOTICE}</p>}
              {collectMode === 'delivery' && (
                <p className="sales-meta" role="status">No recibes dinero ahora: al marcar la entrega anotas lo que te paguen.</p>
              )}
              {collectMode === 'credit' && (
                <>
                  <div className="form-field">
                    <label htmlFor="paid-now">¿Cuánto pagó ahora?</label>
                    <MoneyInput
                      id="paid-now"
                      className="form-input"
                      placeholder="0"
                      value={paidNowInput}
                      onValueChange={raw => setPaidNowInput(raw)}
                    />
                  </div>
                  {collection.error ? (
                    <div className="form-error">{collection.error}</div>
                  ) : (
                    <div className="sales-collect-summary">
                      <span>Pagó ahora: {formatMoney(collection.paidAmount)}</span>
                      <strong>Queda fiado: {formatMoney(collection.creditAmount)}</strong>
                      {collection.paymentMode === 'paid' && <span>Como pagó todo, se registra como «Pagado».</span>}
                    </div>
                  )}
                  {collection.creditAmount > 0 && (
                    <div className="form-field">
                      <label htmlFor="credit-due">Vence (opcional)</label>
                      <input
                        id="credit-due"
                        className="form-input"
                        type="date"
                        value={creditDueDate}
                        onChange={(e) => setCreditDueDate(e.target.value)}
                      />
                      <div className="sales-collect-due">
                        {[7, 15, 30].map((days) => (
                          <button type="button" className="btn" key={days} onClick={() => setCreditDueDate(dueInDays(days))}>
                            +{days} días
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
          {!phone && !courtesyMode && (
            <>
              {payments.map((p, i) => (
                <div className="sales-payment-row" key={i}>
                  <select
                    className="form-input"
                    value={p.method}
                    onChange={(e) => updatePaymentMethod(i, e.target.value as PaymentMethod)}
                  >
                    <option value="cash">Efectivo</option>
                    <option value="card">Tarjeta</option>
                    <option value="transfer">Transferencia</option>
                  </select>
                  <input
                    className="form-input"
                    type="number"
                    min={0}
                    step={moneyStep()}
                    placeholder="0"
                    value={p.amount ? minorToInput(p.amount) : ''}
                    onChange={(e) => updatePaymentAmount(i, e.target.value)}
                  />
                  {payments.length > 1 && (
                    <button className="btn btn-danger" aria-label="Quitar pago" onClick={() => removePaymentLine(i)}>
                      ✕
                    </button>
                  )}
                </div>
              ))}

              <div className="sales-payment-actions">
                <button className="btn" onClick={addPaymentLine}>
                  + Agregar forma de pago
                </button>
                <button className="btn" onClick={fillRemainingOnFirstPayment}>
                  Llenar con el total
                </button>
              </div>
            </>
          )}
          {!phone && !courtesyMode && cashNet > 0 && (
            <div className="sales-cash-tender">
              <div className="sales-cash-input-row">
                <label htmlFor="cash-received">Recibido en efectivo</label>
                <MoneyInput
                  ref={cashInputRef}
                  id="cash-received"
                  className="form-input"
                  value={cashReceivedInput}
                  onValueChange={raw => setCashReceivedInput(raw)}
                />
              </div>
              <div className="sales-cash-actions">
                <button
                  className="btn"
                  type="button"
                  onClick={() => setCashReceivedInput(minorToInput(cashNet))}
                >
                  Exacto
                </button>
                {[2_000, 5_000, 10_000, 20_000, 50_000, 100_000]
                  .map((pesos) => pesos * 100)
                  .filter((amount) => amount >= cashNet)
                  .map((amount) => (
                    <button
                      className="btn"
                      type="button"
                      key={amount}
                      onClick={() => setCashReceivedInput(minorToInput(amount))}
                    >
                      {formatMoney(amount)}
                    </button>
                  ))}
              </div>
              {cashShortage && (
                <div className="sales-cash-shortage">
                  Faltan {formatMoney(cashNet - (cashReceived ?? 0))} de efectivo.
                </div>
              )}
              {cashReceivedInvalid && (
                <div className="sales-cash-shortage">
                  Ingresa un valor válido para el efectivo recibido.
                </div>
              )}
              {cashChange !== null && (
                <div className="sales-cash-change">Vuelto: {formatMoney(cashChange)}</div>
              )}
            </div>
          )}

          {(!phone || remaining !== 0 || courtesyMode) && <div
            className={
              'sales-remaining ' + (remaining === 0 ? 'sales-remaining-ok' : 'sales-remaining-pending')
            }
          >
            {courtesyMode
              ? 'Sin pago: venta de cortesía'
              : remaining === 0
              ? 'Pagos completos'
              : remaining > 0
              ? `Falta ${formatMoney(remaining)}`
              : `Sobran ${formatMoney(-remaining)}`}
          </div>}

          {oversold && (
            <div className="sales-stock-warning">
              {phone
                ? 'Vas a vender más de lo que dice el sistema; te preguntaremos al confirmar.'
                : 'Hay productos que superan el stock mostrado; el servidor confirmará.'}
            </div>
          )}
          {hasInvalidDiscount && (
            <div className="form-error">
              El descuento de una línea no puede superar su importe
            </div>
          )}

          <button
            ref={confirmButtonRef}
            className="btn btn-primary sales-confirm-btn"
            disabled={
              confirming ||
              remaining !== 0 ||
              (phone && !courtesyMode && collection.error !== null) ||
              cashShortage ||
              cashReceivedInvalid ||
              hasInvalidDiscount ||
              heldIssuesRemain ||
              (heldReviewPending && !heldReviewAcknowledged) ||
              (courtesyMode && !courtesyReason.trim())
            }
            onClick={handleConfirmSale}
          >
            {confirming ? 'Registrando...' : phone
              ? collection.creditAmount > 0 && !courtesyMode
                ? collectMode === 'delivery'
                  ? `Vender ${formatMoney(total)}, cobrar al entregar`
                  : collection.paidAmount > 0
                  ? `Cobrar ${formatMoney(collection.paidAmount)} y fiar ${formatMoney(collection.creditAmount)}`
                  : `Fiar ${formatMoney(total)}`
                : `Cobrar ${formatMoney(total)}`
              : 'Confirmar venta'}
          </button>
        </div>
      )}
      </ErrorBoundary>
      </div>
    </div>
  );
}