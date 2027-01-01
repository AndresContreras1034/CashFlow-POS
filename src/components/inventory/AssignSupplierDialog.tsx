import React, { useEffect, useState } from 'react';
import { Modal } from '../ui/Modal';
import { listVariants } from '../../services/inventory.service';
import { linkSupplierVariants, listSuppliers } from '../../services/suppliers.service';
import { getOperatorOrNull } from '../../utils/preferences';

interface Props {
  product: { id: number; name: string };
  onClose: () => void;
  onAssigned: () => void;
  addToast: (message: string, type: 'success' | 'error' | 'info') => void;
}

/** Enlaza un proveedor a todas las presentaciones activas del producto. */
export const AssignSupplierDialog: React.FC<Props> = ({ product, onClose, onAssigned, addToast }) => {
  const [suppliers, setSuppliers] = useState<{ id: number; name: string }[] | null>(null);
  const [supplierId, setSupplierId] = useState<number | ''>('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    listSuppliers({ is_active: true, page_size: 100 })
      .then(page => setSuppliers(page.data.map(s => ({ id: s.id, name: s.name }))))
      .catch(() => {
        setSuppliers([]);
        addToast('No se pudieron cargar los proveedores', 'error');
      });
  }, [addToast]);

  const assign = async () => {
    if (supplierId === '') return;
    setSaving(true);
    try {
      const variants = await listVariants(product.id);
      await linkSupplierVariants(supplierId, {
        variant_ids: variants.filter(v => v.is_active).map(v => v.id),
        updated_by: getOperatorOrNull(),
      });
      addToast('Proveedor asignado', 'success');
      onAssigned();
      onClose();
    } catch (error) {
      addToast(`No se pudo asignar: ${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={`Asignar proveedor a ${product.name}`} onClose={saving ? () => {} : onClose} width={440}>
      {suppliers === null ? (
        <p>Cargando proveedores…</p>
      ) : suppliers.length === 0 ? (
        <p>Todavía no hay proveedores. Créalo en la sección Proveedores y vuelve.</p>
      ) : (
        <select
          className="filter-select"
          aria-label="Proveedor"
          value={supplierId}
          onChange={e => setSupplierId(e.target.value === '' ? '' : Number(e.target.value))}
        >
          <option value="">Elige el proveedor…</option>
          {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      )}
      <div className="import-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>Cancelar</button>
        <button type="button" className="btn btn-primary" onClick={assign} disabled={saving || supplierId === ''}>
          {saving ? 'Asignando…' : 'Asignar'}
        </button>
      </div>
    </Modal>
  );
};
