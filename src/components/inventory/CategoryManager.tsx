import { useEffect, useState, type FormEvent } from 'react';
import { Modal } from '../ui/Modal';
import { ActionSpinner, ActionStatus } from '../ui/ActionButton';
import { useAction } from '../../hooks/useAction';
import { createCategory, listProducts, updateCategory } from '../../services/inventory.service';
import type { Category } from '../../types';
import './CategoryManager.css';

interface Props {
  categories: Category[];
  onClose: () => void;
  /** Recarga las categorías y los productos después de un cambio. */
  onChanged: () => Promise<void>;
  /** Filtra el inventario por la categoría elegida. */
  onShow: (categoryId: number) => void;
}

export function CategoryManager({ categories, onClose, onChanged, onShow }: Props) {
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);
  const [counts, setCounts] = useState<Record<number, number>>({});
  const act = useAction();
  const saving = act.pending;

  useEffect(() => {
    let cancelled = false;
    Promise.all(categories.map(async category => {
      const result = await listProducts({ category_id: category.id, page: 1, page_size: 1 });
      return [category.id, result.total] as const;
    }))
      .then(entries => { if (!cancelled) setCounts(Object.fromEntries(entries)); })
      .catch(() => { /* El conteo es informativo; sin él la lista sigue sirviendo. */ });
    return () => { cancelled = true; };
  }, [categories]);

  /** Un solo guardado a la vez (el runner ignora el doble clic); el resultado o el error se ven junto al botón. */
  const run = (action: () => Promise<unknown>, success: string): Promise<boolean> =>
    act.run(async () => {
      await action();
      await onChanged();
      return success;
    });

  const create = async (event: FormEvent) => {
    event.preventDefault();
    const clean = name.trim();
    if (!clean) return;
    if (await run(() => createCategory({ name: clean }), `Categoría «${clean}» creada.`)) setName('');
  };

  const rename = async (event: FormEvent) => {
    event.preventDefault();
    const clean = editing?.name.trim();
    if (!editing || !clean) return;
    if (await run(() => updateCategory(editing.id, { name: clean }), 'Nombre actualizado.')) setEditing(null);
  };

  return (
    <Modal title="Categorías" onClose={onClose} width={520}>
      <form className="catm-create" onSubmit={create}>
        <input
          autoFocus
          value={name}
          maxLength={100}
          onChange={event => setName(event.target.value)}
          placeholder="Nueva categoría, por ejemplo: Helados"
          aria-label="Nombre de la nueva categoría"
        />
        <button type="submit" className="btn btn-primary" disabled={saving || !name.trim()}>{saving ? <><ActionSpinner /> Guardando…</> : 'Crear'}</button>
      </form>
      <ActionStatus state={act.state} message={act.message} banner />
      <ul className="catm-list">
        {categories.map(category => (
          <li key={category.id}>
            {editing?.id === category.id ? (
              <form onSubmit={rename}>
                <input
                  autoFocus
                  value={editing.name}
                  maxLength={100}
                  onChange={event => setEditing({ id: category.id, name: event.target.value })}
                  aria-label={`Nuevo nombre de ${category.name}`}
                />
                <button type="submit" className="btn btn-primary" disabled={saving || !editing.name.trim()}>{saving ? <><ActionSpinner /> Guardando…</> : 'Guardar'}</button>
                <button type="button" className="btn btn-ghost" onClick={() => setEditing(null)}>Cancelar</button>
              </form>
            ) : (
              <>
                <strong>{category.name}</strong>
                <button type="button" className="catm-count" onClick={() => onShow(category.id)} title="Ver estos productos">
                  {counts[category.id] === undefined ? '…' : `${counts[category.id]} producto${counts[category.id] === 1 ? '' : 's'}`}
                </button>
                <button type="button" className="btn btn-ghost" onClick={() => setEditing({ id: category.id, name: category.name })}>
                  Renombrar
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
    </Modal>
  );
}
