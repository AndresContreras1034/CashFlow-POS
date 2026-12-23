import { useState } from 'react';
import {
  applySupplierImport,
  previewSupplierImport,
} from '../../services/suppliers.service';
import type { SupplierImportPreview, SupplierImportResult } from '../../types/suppliers';
import { errorMessage } from '../../utils/audit';
import { actorField } from '../../utils/preferences';
import {
  canApplyImport,
  IMPORT_EXAMPLE,
  IMPORT_HEADER,
  importTextBlockedReason,
  linkStatusLabel,
  orderedRows,
  previewSummary,
  resultMessage,
  rowErrorText,
  supplierStatusLabel,
} from '../../utils/supplierImport';
import { ActionButton } from '../ui/ActionButton';
import { Modal } from '../ui/Modal';
import './SuppliersBase.css';
import './SupplierImportDialog.css';

interface Props {
  onClose: () => void;
  /** Se llama tras aplicar de verdad (para refrescar la lista). */
  onApplied: (result: SupplierImportResult) => void;
}

/**
 * U-03: «Importar proveedores». Pega el texto o elige un CSV (`proveedor,telefono,producto_codigo`),
 * revisa la vista previa (nuevos / ya existen / con error) y aplica. Todo o nada; repetir no duplica.
 */
export const SupplierImportDialog: React.FC<Props> = ({ onClose, onApplied }) => {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<SupplierImportPreview | null>(null);
  const [previewedText, setPreviewedText] = useState<string | null>(null);
  const [result, setResult] = useState<SupplierImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const blocked = importTextBlockedReason(text);
  const canApply = canApplyImport(preview, previewedText, text);

  const edit = (value: string) => {
    setText(value);
    setResult(null);
    setError(null);
  };

  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      edit(await file.text());
    } catch (cause) {
      setError(`No se pudo leer el archivo: ${errorMessage(cause)}`);
    }
  };

  const runPreview = async (): Promise<string> => {
    setError(null);
    setResult(null);
    const sent = text;
    const found = await previewSupplierImport({ text: sent });
    setPreview(found);
    setPreviewedText(sent);
    return found.can_apply
      ? 'Vista previa lista: revisa y aplica'
      : `${found.error_rows} filas con error: corrígelas`;
  };

  const runApply = async (): Promise<string> => {
    const sent = text;
    const outcome = await applySupplierImport({ text: sent, ...actorField('updated_by') });
    setResult(outcome);
    setPreview(outcome.preview);
    setPreviewedText(sent);
    if (!outcome.applied) throw new Error(resultMessage(outcome));
    onApplied(outcome);
    return resultMessage(outcome);
  };

  const shown = preview ? orderedRows(preview.rows) : [];
  const errorRows = shown.filter(row => row.error !== null);

  return (
    <Modal title="Importar proveedores" onClose={onClose} width={900}>
      <div className="supplier-import">
        <p className="supplier-import-intro">
          Una línea por proveedor y producto: <code>{IMPORT_HEADER}</code>. El teléfono y el código son
          opcionales (el código es el SKU o el código de barras del producto; varios códigos
          van separados con <code>|</code>). Repetir la importación no duplica nada, y un proveedor
          que ya existe no se modifica: solo se le agregan productos.
        </p>

        <div className="supplier-import-tools">
          <label className="suppliers-btn supplier-import-file">
            Elegir archivo CSV…
            <input
              type="file"
              accept=".csv,.txt,text/csv,text/plain"
              onChange={event => { void pickFile(event.target.files?.[0]); event.target.value = ''; }}
            />
          </label>
          <button type="button" className="suppliers-btn" onClick={() => edit(IMPORT_EXAMPLE)}>
            Ver un ejemplo
          </button>
        </div>

        <textarea
          className="suppliers-textarea supplier-import-text"
          rows={8}
          spellCheck={false}
          aria-label="Lista de proveedores y productos"
          placeholder={IMPORT_EXAMPLE}
          value={text}
          onChange={event => edit(event.target.value)}
        />

        <div className="supplier-import-actions">
          <ActionButton
            className="suppliers-btn"
            disabled={blocked !== null}
            pendingLabel="Revisando…"
            errorPrefix="No se pudo revisar la lista"
            action={runPreview}
          >Vista previa</ActionButton>
          {blocked && text.trim() !== '' && <span className="supplier-import-hint">{blocked}</span>}
        </div>

        {error && <div className="supplier-import-error" role="alert">{error}</div>}

        {preview && (
          <section className="supplier-import-preview" aria-label="Vista previa de la importación">
            <p className="supplier-import-summary" role="status">
              <strong>{previewSummary(preview)}</strong>
            </p>

            {errorRows.length > 0 && (
              <ul className="supplier-import-errors" aria-label="Filas con error">
                {errorRows.map(row => (
                  <li key={`${row.line}-${row.product_code ?? ''}`} role="alert">{rowErrorText(row)}</li>
                ))}
              </ul>
            )}

            <div className="supplier-import-table-wrap">
              <table className="supplier-import-table">
                <caption className="suppliers-sr-only">Filas de la importación</caption>
                <thead>
                  <tr>
                    <th scope="col">Línea</th>
                    <th scope="col">Proveedor</th>
                    <th scope="col">Producto</th>
                    <th scope="col">Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map(row => (
                    <tr
                      key={`${row.line}-${row.product_code ?? ''}-${row.supplier}`}
                      className={row.error ? 'supplier-import-row-error' : undefined}
                    >
                      <td>{row.line}</td>
                      <td>{row.supplier || '—'}{row.phone ? <span className="supplier-import-hint"> · {row.phone}</span> : null}</td>
                      <td>
                        {row.product_code
                          ? <>{row.product_name ?? '—'}<span className="supplier-import-hint"> · {row.product_code}</span></>
                          : <span className="supplier-import-hint">Solo el proveedor</span>}
                      </td>
                      <td>
                        {row.error
                          ? <span className="supplier-import-bad">✕ {row.error}</span>
                          : <>{supplierStatusLabel(row.supplier_status)} · {linkStatusLabel(row.link_status)}</>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {result?.applied && (
          <div className="supplier-import-result" role="status">
            ✓ {resultMessage(result)}
          </div>
        )}

        <div className="supplier-import-footer">
          <button type="button" className="suppliers-btn" onClick={onClose}>
            {result?.applied ? 'Cerrar' : 'Cancelar'}
          </button>
          <ActionButton
            className="suppliers-btn suppliers-btn-primary"
            disabled={!canApply || result?.applied === true}
            pendingLabel="Importando…"
            errorPrefix="No se importó nada"
            action={runApply}
          >
            {preview && preview.can_apply
              ? `Aplicar (${preview.new_suppliers} proveedores, ${preview.new_links} vínculos)`
              : 'Aplicar'}
          </ActionButton>
        </div>
      </div>
    </Modal>
  );
};
