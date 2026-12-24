import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyStocktake,
  cancelStocktake,
  findStocktakeLineByCode,
  getCurrentStocktake,
  getStocktakeReview,
  incrementStocktakeCount,
  listStocktakeLines,
  setStocktakeCount,
  startStocktake,
} from '../../services/stocktake.service';
import { listCategories } from '../../services/inventory.service';
import type { Category, Stocktake, StocktakeCountLineDto, StocktakeReviewDto } from '../../types';
import { errorMessage } from '../../utils/audit';
import { askConfirm } from '../../utils/confirm';
import { actorField } from '../../utils/preferences';
import { countedText, differenceText, lineLabel, parseCount, progressText } from '../../utils/stocktake';

const PENDING_PAGE = 8;

/** ADM-16: conteo físico guiado. Cuenta a ciegas (no muestra lo que dice el sistema) hasta revisar. */
export const StocktakePanel: React.FC<{ onApplied?: () => void }> = ({ onApplied }) => {
  const [current, setCurrent] = useState<Stocktake | null | undefined>(undefined);
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoryId, setCategoryId] = useState('');
  const [pending, setPending] = useState<StocktakeCountLineDto[]>([]);
  const [active, setActive] = useState<StocktakeCountLineDto | null>(null);
  const [code, setCode] = useState('');
  const [amount, setAmount] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [review, setReview] = useState<StocktakeReviewDto | null>(null);
  const [busy, setBusy] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);

  const fail = (cause: unknown) => setMessage(errorMessage(cause));

  const refresh = useCallback(async () => {
    const open = await getCurrentStocktake();
    setCurrent(open);
    if (open) {
      const page = await listStocktakeLines(open.id, { only_pending: true, page: 1, page_size: PENDING_PAGE });
      setPending(page.data);
    } else {
      setPending([]);
    }
  }, []);

  useEffect(() => {
    refresh().catch(fail);
    listCategories().then(setCategories).catch(() => undefined);
  }, [refresh]);

  const pick = (line: StocktakeCountLineDto | null) => {
    setActive(line);
    setAmount(line ? countedText(line) : '');
    setMessage(null);
  };

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(false);
    }
  };

  const start = () => run(async () => {
    await startStocktake({ category_id: categoryId ? Number(categoryId) : null, ...actorField('created_by') });
    setReview(null);
    await refresh();
  });

  const scan = () => run(async () => {
    if (!current || code.trim() === '') return;
    const found = await findStocktakeLineByCode(current.id, code.trim());
    setCode('');
    if (found.length === 0) {
      pick(null);
      setMessage('Ese código no está en este conteo');
    } else if (found.length === 1) {
      pick(found[0]);
    } else {
      setPending(found);
      pick(null);
      setMessage(`${found.length} productos con ese código: elige uno de la lista`);
    }
  });

  const next = () => run(async () => {
    if (!current) return;
    const page = await listStocktakeLines(current.id, { only_pending: true, page: 1, page_size: 1 });
    pick(page.data[0] ?? null);
    if (page.data.length === 0) setMessage('No queda nada por contar. Puedes revisar el conteo.');
  });

  const save = () => run(async () => {
    if (!current || !active) return;
    const parsed = parseCount(amount, active.fractional === true);
    if (!parsed.ok) {
      setMessage(parsed.message);
      return;
    }
    await setStocktakeCount(current.id, active.variant_id, parsed.milli);
    pick(null);
    await refresh();
    codeRef.current?.focus();
  });

  const plusOne = () => run(async () => {
    if (!current || !active) return;
    const total = await incrementStocktakeCount(current.id, active.variant_id);
    setAmount(String(total));
    await refresh();
  });

  const openReview = () => run(async () => {
    if (current) setReview(await getStocktakeReview(current.id));
  });

  const apply = () => run(async () => {
    if (!current || !review) return;
    const uncounted = review.summary.uncounted;
    const question = `Se ajustará el inventario según lo contado${uncounted > 0 ? ` (${uncounted} productos sin contar quedan igual)` : ''}. ¿Aplicar?`;
    if (!(await askConfirm(question))) return;
    const result = await applyStocktake(current.id, actorField('created_by').created_by);
    setMessage(`Listo: ${result.adjusted} ajustados, ${result.unchanged} sin cambio`);
    setReview(null);
    pick(null);
    await refresh();
    onApplied?.();
  });

  const cancel = () => run(async () => {
    if (!current || !(await askConfirm('¿Cancelar el conteo? Se pierde lo contado y el inventario no cambia.'))) return;
    await cancelStocktake(current.id);
    setReview(null);
    pick(null);
    await refresh();
  });

  if (current === undefined) return <p role="status">Cargando conteo…</p>;

  if (current === null) {
    return (
      <section className="stocktake-panel" aria-label="Conteo físico">
        <p>Cuenta lo que hay en el estante y compáralo con el sistema. El conteo es a ciegas: no verás cuánto dice el sistema hasta revisar.</p>
        <label>
          {'Qué contar '}
          <select value={categoryId} onChange={event => setCategoryId(event.target.value)}>
            <option value="">Todo el inventario</option>
            {categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
          </select>
        </label>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void start()}>Empezar conteo</button>
        {message && <p role="status">{message}</p>}
      </section>
    );
  }

  return (
    <section className="stocktake-panel" aria-label="Conteo físico">
      <p role="status"><strong>{progressText(current)}</strong>{current.category_name ? ` · ${current.category_name}` : ''}</p>
      <progress max={Math.max(current.total_lines, 1)} value={current.counted_lines} aria-label="Avance del conteo" />

      {review ? (
        <div className="stocktake-review">
          <p>{`${review.summary.matching} coinciden · ${review.summary.with_difference} con diferencia · ${review.summary.uncounted} sin contar`}</p>
          {review.summary.moved_during_count > 0 && (
            <p role="alert">{`${review.summary.moved_during_count} productos se movieron mientras contabas (venta o compra): revísalos.`}</p>
          )}
          <table>
            <thead><tr><th>Producto</th><th>Sistema</th><th>Contado</th><th>Diferencia</th></tr></thead>
            <tbody>
              {review.lines.map(line => (
                <tr key={line.variant_id}>
                  <td>{lineLabel(line)}{line.moved_during_count ? ' ⚠' : ''}</td>
                  <td>{line.expected_stock}</td>
                  <td>{line.counted_stock}</td>
                  <td>{differenceText(line)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void apply()}>Aplicar ajustes</button>
          <button type="button" className="btn" disabled={busy} onClick={() => setReview(null)}>Seguir contando</button>
        </div>
      ) : (
        <>
          <form onSubmit={event => { event.preventDefault(); void scan(); }}>
            <label>
              {'Escanea o escribe el código '}
              <input ref={codeRef} value={code} onChange={event => setCode(event.target.value)} autoFocus />
            </label>
            <button type="submit" className="btn" disabled={busy}>Buscar</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void next()}>Siguiente sin contar</button>
          </form>

          {active && (
            <div className="stocktake-active" role="group" aria-label="Producto que estás contando">
              <h3>{lineLabel(active)}</h3>
              <label>
                {'Cantidad contada '}
                <input
                  value={amount}
                  inputMode={active.fractional ? 'decimal' : 'numeric'}
                  onChange={event => setAmount(event.target.value)}
                />
              </label>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>Guardar</button>
              <button type="button" className="btn" disabled={busy || active.fractional === true} onClick={() => void plusOne()}>Sumar 1</button>
              <button type="button" className="btn" disabled={busy} onClick={() => pick(null)}>Dejar</button>
            </div>
          )}

          {pending.length > 0 && (
            <>
              <h3>Faltan por contar</h3>
              <ul>
                {pending.map(line => (
                  <li key={line.variant_id}>
                    <button type="button" className="btn-link" onClick={() => pick(line)}>{lineLabel(line)}</button>
                  </li>
                ))}
              </ul>
            </>
          )}

          <button type="button" className="btn btn-primary" disabled={busy || current.counted_lines === 0} onClick={() => void openReview()}>
            Revisar diferencias
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void cancel()}>Cancelar conteo</button>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
};
