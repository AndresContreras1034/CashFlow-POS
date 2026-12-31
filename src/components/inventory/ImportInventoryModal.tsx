import { formatMoney } from '../../utils/format';
import React, { useState } from 'react';
import { fileMoment, fileName } from '../../utils/fileNames';
import { open, save } from '@tauri-apps/plugin-dialog';
import { Modal } from '../ui/Modal';
import { notifyBackupChanged } from '../../hooks/useBackupStatus';
import { ImportSummaryDto } from '../../types';
import { getOperatorOrNull } from '../../utils/preferences';
import {
  previewImportInventory,
  executeImportInventory,
  exportInventoryTemplate,
} from '../../services/inventory.service';
import { ActionSpinner } from '../ui/ActionButton';

interface Props {
  onClose: () => void;
  onImported: () => void;
  addToast: (message: string, type: 'success' | 'error' | 'info') => void;
}

const importStatusLabel: Record<string, string> = {
  new_product: 'Producto nuevo',
  existing_product: 'Producto existente',
  supplier_link: 'Asignar proveedor',
  skipped_duplicate_sku: 'SKU duplicado',
  error: 'Error',
};

const errorMessage = (error: unknown): string =>
  typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : 'Error desconocido';

export const ImportInventoryModal: React.FC<Props> = ({ onClose, onImported, addToast }) => {
  const [filePath, setFilePath] = useState<string | null>(null);
  const [summary, setSummary] = useState<ImportSummaryDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'backup' | 'import'>('idle');
  const [savingTemplate, setSavingTemplate] = useState(false);
  const handleClose = () => {
    if (!executing) onClose();
  };

  const handlePickFile = async () => {
    setLoading(true);
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: 'Excel', extensions: ['xlsx'] }],
      });
      if (!selected || Array.isArray(selected)) return;

      setFilePath(selected);
      setSummary(null);
      const res = await previewImportInventory(selected);
      setSummary(res);
    } catch (error) {
      addToast(`No se pudo leer el archivo: ${errorMessage(error)}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleTemplate = async () => {
    try {
      const path = await save({
        defaultPath: fileName('Plantilla-Inventario', fileMoment().slice(0, 10), 'xlsx'),
        filters: [{ name: 'Excel', extensions: ['xlsx'] }],
      });
      if (!path) return;

      setSavingTemplate(true);
      await exportInventoryTemplate(path);
      addToast('Plantilla guardada', 'success');
    } catch (error) {
      addToast(`No se pudo guardar la plantilla: ${errorMessage(error)}`, 'error');
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleConfirm = async () => {
    if (!filePath) return;
    setExecuting(true);
    setPhase('backup');
    try {
      const timer = window.setTimeout(() => setPhase('import'), 4_000);
      let res;
      try {
        res = await executeImportInventory(filePath, getOperatorOrNull());
      } finally {
        window.clearTimeout(timer);
      }

      if (!res.can_execute) {
        setSummary(res);
        addToast('No se importó nada: el archivo tiene errores', 'error');
        return;
      }

      const skipped = res.skipped > 0 ? `, ${res.skipped} omitidas` : '';
      addToast(
        `Importación completa: ${res.new_products} productos nuevos, ${res.new_variants} variantes${
          res.supplier_links > 0 ? `, ${res.supplier_links} con proveedor asignado` : ''
        }${skipped}`,
        'success'
      );
      onImported();
      notifyBackupChanged();
      onClose();
    } catch (error) {
      addToast(`Error al importar: ${errorMessage(error)}`, 'error');
    } finally {
      setExecuting(false);
      setPhase('idle');
    }
  };

  return (
    <Modal title="Importar inventario desde Excel" onClose={handleClose}>
      <div className="import-modal">
        <div className="import-actions">
          <button className="btn btn-ghost" onClick={handleTemplate} disabled={savingTemplate}>
            {savingTemplate ? 'Guardando plantilla...' : 'Descargar plantilla'}
          </button>
          {!filePath && (
            <button className="btn btn-primary" onClick={handlePickFile} disabled={loading}>
              Seleccionar archivo .xlsx
            </button>
          )}
        </div>

        {filePath && (
          <div className="import-file-row">
            <p className="import-filepath">{filePath}</p>
            <button className="btn btn-ghost" onClick={handlePickFile} disabled={loading}>
              Cambiar archivo
            </button>
          </div>
        )}

        {loading && <p className="import-loading">Analizando archivo...</p>}

        {summary && (
          <>
            <div className="import-summary-grid">
              <div><span>Categorías nuevas</span><strong>{summary.new_categories}</strong></div>
              <div><span>Productos nuevos</span><strong>{summary.new_products}</strong></div>
              <div><span>Variantes nuevas</span><strong>{summary.new_variants}</strong></div>
              <div><span>Con proveedor asignado</span><strong>{summary.supplier_links}</strong></div>
              <div><span>Omitidas (ya existen)</span><strong>{summary.skipped}</strong></div>
              <div className={summary.errors > 0 ? 'import-summary-error' : ''}>
                <span>Errores</span><strong>{summary.errors}</strong>
              </div>
            </div>

            {summary.skipped > 0 && (
              <p className="import-blocked-note">
                Las filas omitidas no cambian nada: importar no actualiza precios ni existencias de lo que ya está.
              </p>
            )}

            {summary.new_suppliers.length > 0 && (
              <p className="import-blocked-note">
                Se van a crear estos proveedores (revisa que no estén mal escritos): {summary.new_suppliers.join(', ')}
              </p>
            )}

            <div className="import-rows-table-wrap">
              <table className="import-rows-table">
                <thead>
                  <tr>
                    <th>Fila</th>
                    <th>Producto</th>
                    <th>SKU</th>
                    <th>Precio</th>
                    <th>Existencias</th>
                    <th>Estado</th>
                    <th>Mensaje</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.rows.map((row) => (
                    <tr key={row.row_number} className={`import-row import-row--${row.status}`}>
                      <td>{row.row_number}</td>
                      <td>{row.product_name}</td>
                      <td>{row.sku ?? '—'}</td>
                      <td>{row.price == null ? '—' : formatMoney(row.price)}</td>
                      <td>{row.stock_milli == null ? '—' : (row.stock_milli / 1000).toLocaleString('es-CO')}</td>
                      <td>{importStatusLabel[row.status] ?? row.status}</td>
                      <td>{row.message ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {summary.rows_truncated && (
              <p className="import-blocked-note">
                Mostrando {summary.rows.length} de {summary.total_rows} filas (errores y omitidas primero).
              </p>
            )}

            <div className="import-actions">
              <button className="btn btn-ghost" onClick={handleClose} disabled={executing}>
                Cancelar
              </button>
              <button
                className="btn btn-primary"
                disabled={!summary.can_execute || executing}
                onClick={handleConfirm}
              >
                {executing
                  ? <><ActionSpinner /> {phase === 'backup' ? 'Haciendo backup de seguridad…' : 'Importando…'}</>
                  : summary.supplier_links > 0
                    ? `Confirmar (${summary.new_variants} nuevas, ${summary.supplier_links} con proveedor)`
                    : `Confirmar importación (${summary.new_variants} variantes)`}
              </button>
            </div>

            {executing && (
              <p className="import-blocked-note">
                Se guarda una copia de seguridad antes de importar. No cierres la aplicación.
              </p>
            )}

            {!summary.can_execute && (
              <p className="import-blocked-note">
                Corrige los errores en el archivo antes de poder confirmar la importación.
              </p>
            )}
          </>
        )}
      </div>
    </Modal>
  );
};