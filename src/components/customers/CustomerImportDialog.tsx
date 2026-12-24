import { useState } from 'react';
import { applyCustomerImport, previewCustomerImport, type CustomerImportPreview, type CustomerImportResult } from '../../services/customers.service';
import { errorMessage } from '../../utils/audit';
import {
  canApplyImport, CUSTOMER_IMPORT_EXAMPLE, CUSTOMER_IMPORT_HEADER, importTextBlockedReason, orderedRows,
  previewSummary, resultMessage, rowErrorText, statusLabel,
} from '../../utils/customerImport';
import { listaMunicipios } from '../../utils/municipios';
import { actorField } from '../../utils/preferences';
import { ActionButton } from '../ui/ActionButton';
import { Modal } from '../ui/Modal';
import '../suppliers/SuppliersBase.css';
import '../suppliers/SupplierImportDialog.css';

interface Props {
  onClose: () => void;
  /** Se llama tras aplicar de verdad (para refrescar la lista). */
  onApplied: (result: CustomerImportResult) => void;
}

/**
 * «Importar tiendas»: pega el texto o elige un CSV, revisa la vista previa (nuevas / ya existen /
 * con error) y aplica. Todo o nada; repetir el archivo no duplica y lo que ya existe no se modifica.
 */
export const CustomerImportDialog: React.FC<Props> = ({ onClose, onApplied }) => {
  const [text, setText] = useState('');
  const [municipality, setMunicipality] = useState('');
  const [preview, setPreview] = useState<CustomerImportPreview | null>(null);
  const [previewedKey, setPreviewedKey] = useState<string | null>(null);
  const [result, setResult] = useState<CustomerImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // El municipio por defecto cambia las direcciones: se revisa de nuevo si se cambia.
  const key = `${municipality}\u0000${text}`;
  const blocked = importTextBlockedReason(text);
  const canApply = canApplyImport(preview, previewedKey, key);

  const edit = (value: string) => { setText(value); setResult(null); setError(null); };

  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    try { edit(await file.text()); } catch (cause) { setError(`No se pudo leer el archivo: ${errorMessage(cause)}`); }
  };

  const input = () => ({ text, default_municipality: municipality || null });

  const runPreview = async (): Promise<string> => {
    setError(null); setResult(null);
    const sent = key;
    const found = await previewCustomerImport(input());
    setPreview(found); setPreviewedKey(sent);
    return found.can_apply ? 'Vista previa lista: revisa y aplica' : `${found.error_rows} filas con error: corrígelas`;
  };

  const runApply = async (): Promise<string> => {
    const sent = key;
    const outcome = await applyCustomerImport({ ...input(), ...actorField('created_by') });
    setResult(outcome); setPreview(outcome.preview); setPreviewedKey(sent);
    if (!outcome.applied) throw new Error(resultMessage(outcome));
    onApplied(outcome);
    return resultMessage(outcome);
  };

  const shown = preview ? orderedRows(preview.rows) : [];
  const errorRows = shown.filter(row => row.error !== null);

  return (
    <Modal title="Importar tiendas" onClose={onClose} width={900}>
      <div className="supplier-import">
        <p className="supplier-import-intro">
          Una línea por tienda: <code>{CUSTOMER_IMPORT_HEADER}</code>. Solo el nombre es obligatorio. El municipio se guarda
          al final de la dirección (como en el resto de la app). Repetir la importación no duplica nada, y una tienda que
          ya existe (mismo nombre y misma dirección o teléfono) no se modifica.
        </p>
        <div className="supplier-import-tools">
          <label className="suppliers-btn supplier-import-file">
            Elegir archivo CSV…
            <input type="file" accept=".csv,.txt,text/csv,text/plain"
              onChange={event => { void pickFile(event.target.files?.[0]); event.target.value = ''; }} />
          </label>
          <button type="button" className="suppliers-btn" onClick={() => edit(CUSTOMER_IMPORT_EXAMPLE)}>Ver un ejemplo</button>
          <label className="supplier-import-hint">
            Municipio para las filas que no lo traen{' '}
            <select aria-label="Municipio por defecto" value={municipality} onChange={event => setMunicipality(event.target.value)}>
              <option value="">No agregar ninguno</option>
              {listaMunicipios().map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
        </div>
        <textarea className="suppliers-textarea supplier-import-text" rows={8} spellCheck={false}
          aria-label="Lista de tiendas" placeholder={CUSTOMER_IMPORT_EXAMPLE} value={text}
          onChange={event => edit(event.target.value)} />
        <div className="supplier-import-actions">
          <ActionButton className="suppliers-btn" disabled={blocked !== null} pendingLabel="Revisando…"
            errorPrefix="No se pudo revisar la lista" action={runPreview}>Vista previa</ActionButton>
          {blocked && text.trim() !== '' && <span className="supplier-import-hint">{blocked}</span>}
        </div>
        {error && <div className="supplier-import-error" role="alert">{error}</div>}
        {preview && (
          <section className="supplier-import-preview" aria-label="Vista previa de la importación">
            <p className="supplier-import-summary" role="status"><strong>{previewSummary(preview)}</strong></p>
            {errorRows.length > 0 && (
              <ul className="supplier-import-errors" aria-label="Filas con error">
                {errorRows.map(row => <li key={row.line} role="alert">{rowErrorText(row)}</li>)}
              </ul>
            )}
            <div className="supplier-import-table-wrap">
              <table className="supplier-import-table">
                <caption className="suppliers-sr-only">Filas de la importación</caption>
                <thead><tr><th scope="col">Línea</th><th scope="col">Tienda</th><th scope="col">Dirección</th><th scope="col">Estado</th></tr></thead>
                <tbody>
                  {shown.map(row => (
                    <tr key={row.line} className={row.error ? 'supplier-import-row-error' : undefined}>
                      <td>{row.line}</td>
                      <td>{row.name || '—'}{row.phone ? <span className="supplier-import-hint"> · {row.phone}</span> : null}</td>
                      <td>{row.address ?? <span className="supplier-import-hint">Sin dirección</span>}</td>
                      <td>{row.error ? <span className="supplier-import-bad">✕ {row.error}</span> : statusLabel(row.status)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
        {result?.applied && <div className="supplier-import-result" role="status">✓ {resultMessage(result)}</div>}
        <div className="supplier-import-footer">
          <button type="button" className="suppliers-btn" onClick={onClose}>{result?.applied ? 'Cerrar' : 'Cancelar'}</button>
          <ActionButton className="suppliers-btn suppliers-btn-primary" disabled={!canApply || result?.applied === true}
            pendingLabel="Importando…" errorPrefix="No se importó nada" action={runApply}>
            {preview && preview.can_apply ? `Aplicar (${preview.new_customers} tiendas)` : 'Aplicar'}
          </ActionButton>
        </div>
      </div>
    </Modal>
  );
};
