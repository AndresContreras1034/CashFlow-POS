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
import { useAction, type ActionResult } from '../../hooks/useAction';
import { ActionSpinner, ActionStatus } from '../ui/ActionButton';
import { countedText, differenceText, lineLabel, parseCount, progressText } from '../../utils/stocktake';
import './StocktakePanel.css';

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
  const act = useAction({ minPendingMs: 150 });
  const busy = act.pending;
  const [working, setWorking] = useState('');
  const codeRef = useRef<HTMLInputElement>(null);
  const [matches, setMatches] = useState<StocktakeCountLineDto[] | null>(null);
  const searchRequest = useRef(0);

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
    searchRequest.current += 1;
    setMatches(null);
    setCode('');
    setMessage(null);
  };

  /** Un solo hilo de acciones: el runner ignora un segundo clic mientras hay una en curso; el error se ve junto a los botones. */
  const run = (name: string, action: () => Promise<ActionResult>, errorPrefix?: string) => {
    setWorking(name);
    return act.run(action, { errorPrefix });
  };
  const label = (name: string, text: string, pendingText: string) =>
    busy && working === name ? <><ActionSpinner /> <span>{pendingText}</span></> : text;

  const start = () => run('start', async () => {
    await startStocktake({ category_id: categoryId ? Number(categoryId) : null, ...actorField('created_by') });
    setReview(null);
    await refresh();
    return 'Conteo empezado';
  }, 'No se pudo empezar el conteo');

  const searchByName = async (text: string) => {
    if (!current) return [];
    const page = await listStocktakeLines(current.id, { search: text, page: 1, page_size: 12 });
    return page.data;
  };

  /** Mientras escribe salen las coincidencias por nombre. */
  const type = (text: string) => {
    setCode(text);
    setMessage(null);
    const id = ++searchRequest.current;
    if (text.trim().length < 2) {
      setMatches(null);
      return;
    }
    searchByName(text.trim()).then(found => { if (id === searchRequest.current) setMatches(found); }).catch(fail);
  };

  /** Enter: primero como código de barras (lector), si no, por nombre. */
  const scan = () => run('scan', async () => {
    if (!current || code.trim() === '') return 'Escribe el nombre del producto';
    let found = await findStocktakeLineByCode(current.id, code.trim());
    if (found.length === 0) found = await searchByName(code.trim());
    if (found.length === 1) {
      pick(found[0]);
    } else {
      searchRequest.current += 1;
      setMatches(found);
    }
    return 'Búsqueda lista';
  }, 'No se pudo buscar');

  const next = () => run('next', async () => {
    if (!current) return;
    const page = await listStocktakeLines(current.id, { only_pending: true, page: 1, page_size: 1 });
    pick(page.data[0] ?? null);
    if (page.data.length === 0) setMessage('No queda nada por contar. Puedes revisar el conteo.');
    return page.data.length === 0 ? 'Nada por contar' : 'Siguiente listo';
  }, 'No se pudo buscar el siguiente');

  const save = () => run('save', async () => {
    if (!current || !active) return;
    const parsed = parseCount(amount, active.fractional === true);
    if (!parsed.ok) {
      throw new Error(parsed.message);
    }
    await setStocktakeCount(current.id, active.variant_id, parsed.milli);
    pick(null);
    await refresh();
    codeRef.current?.focus();
    return 'Conteo guardado';
  }, 'No se pudo guardar el conteo');

  const plusOne = () => run('plusOne', async () => {
    if (!current || !active) return;
    const total = await incrementStocktakeCount(current.id, active.variant_id);
    setAmount(String(total));
    await refresh();
    return `Contado: ${total}`;
  }, 'No se pudo sumar 1');

  const openReview = () => run('openReview', async () => {
    if (current) setReview(await getStocktakeReview(current.id));
    return 'Revisión lista';
  }, 'No se pudo abrir la revisión');

  const apply = () => run('apply', async () => {
    if (!current || !review) return;
    const uncounted = review.summary.uncounted;
    const question = `Se ajustará el inventario según lo contado${uncounted > 0 ? ` (${uncounted} productos sin contar quedan igual)` : ''}. Antes importa las jornadas de todos los celulares, y no cuentes mercancía ya vendida que falta por entregar. ¿Aplicar?`;
    if (!(await askConfirm(question))) return { message: 'Aplicación cancelada', silent: true };
    const result = await applyStocktake(current.id, actorField('created_by').created_by);
    setReview(null);
    pick(null);
    await refresh();
    onApplied?.();
    // (Antes se guardaba con setMessage, pero pick(null) lo borraba al instante: ahora sale junto al botón.)
    return `Listo: ${result.adjusted} ajustados, ${result.unchanged} sin cambio`;
  }, 'No se aplicó el conteo');

  const cancel = () => run('cancel', async () => {
    if (!current) return;
    if (!(await askConfirm('¿Cancelar el conteo? Se pierde lo contado y el inventario no cambia.'))) return { message: 'El conteo sigue abierto', silent: true };
    await cancelStocktake(current.id);
    setReview(null);
    pick(null);
    await refresh();
    return 'Conteo cancelado';
  }, 'No se pudo cancelar el conteo');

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
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void start()} aria-busy={busy && working === 'start'}>{label('start', 'Empezar conteo', 'Empezando…')}</button>
        <ActionStatus state={act.state} message={act.message} banner />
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
          <div className="stocktake-buttons">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void apply()}>{label('apply', 'Aplicar ajustes', 'Aplicando…')}</button>
          <button type="button" className="btn" disabled={busy} onClick={() => setReview(null)}>Seguir contando</button>
          </div>
        </div>
      ) : (
        <>
          <form className="stocktake-search" onSubmit={event => { event.preventDefault(); void scan(); }}>
            <label htmlFor="stocktake-search">¿Qué producto vas a contar?</label>
            <div className="stocktake-buttons">
              <input id="stocktake-search" ref={codeRef} value={code} placeholder="Escribe el nombre (o usa el lector)"
                onChange={event => type(event.target.value)} autoFocus />
              <button type="button" className="btn" disabled={busy} onClick={() => void next()}>{label('next', 'Siguiente sin contar', 'Buscando…')}</button>
            </div>
          </form>
          {matches && matches.length === 0 && <p role="status">Ningún producto de este conteo coincide.</p>}
          {matches && matches.length > 0 && (
            <ul aria-label="Coincidencias">
              {matches.map(line => (
                <li key={line.variant_id}>
                  <button type="button" className="btn-link" onClick={() => pick(line)}>
                    {lineLabel(line)}{countedText(line) !== '' ? ` — ya contado: ${countedText(line)}` : ''}
                  </button>
                </li>
              ))}
            </ul>
          )}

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
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>{label('save', 'Guardar', 'Guardando…')}</button>
              <button type="button" className="btn" disabled={busy || active.fractional === true} onClick={() => void plusOne()}>{label('plusOne', 'Sumar 1', 'Sumando…')}</button>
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

          <div className="stocktake-buttons">
          <button type="button" className="btn btn-primary" disabled={busy || current.counted_lines === 0} onClick={() => void openReview()}>
            {label('openReview', 'Revisar diferencias', 'Revisando…')}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void cancel()}>{label('cancel', 'Cancelar conteo', 'Cancelando…')}</button>
          </div>
        </>
      )}
      <ActionStatus state={act.state} message={act.message} banner />
      {message && <p role="status">{message}</p>}
    </section>
  );
};
