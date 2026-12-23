// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { last, setupDom, user } from '../../test/dom';
import type { LinkableVariant } from '../../types/suppliers';

vi.mock('../../services/inventory.service', () => ({ listCategories: vi.fn() }));
vi.mock('../../services/suppliers.service', () => ({
  linkSupplierVariants: vi.fn(), listLinkableVariantIds: vi.fn(), searchLinkableVariants: vi.fn(),
}));

import { listCategories } from '../../services/inventory.service';
import { linkSupplierVariants, listLinkableVariantIds, searchLinkableVariants } from '../../services/suppliers.service';
import { SupplierLinkPicker } from './SupplierLinkPicker';

setupDom();

const variantRow = (id: number, name: string, over: Partial<LinkableVariant> = {}): LinkableVariant => ({
  variant_id: id, product_id: id, product_name: name, brand: null, attributes: {}, sku: `SKU-${id}`, barcode: null,
  category_name: 'Dulces', stock: 10, stock_min: 2, variant_cost: 150000, linked_here: false, supplier_count: 0, ...over,
});
const ROWS = [variantRow(1, 'Chocolatina'), variantRow(2, 'Caramelo', { supplier_count: 2 }), variantRow(3, 'Gomitas', { linked_here: true })];

const mount = () => {
  const props = { onClose: vi.fn(), onSaved: vi.fn(), onNotify: vi.fn() };
  render(<SupplierLinkPicker supplierId={9} {...props} />);
  return props;
};
const searchBox = () => screen.getByPlaceholderText(/Buscar producto/);

beforeEach(() => {
  vi.mocked(listCategories).mockResolvedValue([{ id: 4, name: 'Dulces', is_active: true, created_at: '', updated_at: '' }]);
  vi.mocked(searchLinkableVariants).mockResolvedValue({ data: ROWS, total: 3, page: 1, page_size: 50, total_pages: 1 });
  vi.mocked(listLinkableVariantIds).mockResolvedValue({ ids: [1, 2], truncated: false } as never);
  vi.mocked(linkSupplierVariants).mockResolvedValue({ linked: 2, already_linked: 0 } as never);
});

describe('buscador proveedor↔producto (interacción real)', () => {
  it('sin texto ni categoría no consulta y pide al menos 2 letras; con 1 letra también', async () => {
    const u = user();
    mount();
    expect(screen.getByText('Escribe al menos 2 letras o elige una categoría')).toBeInTheDocument();
    await u.type(searchBox(), 'c');
    expect(screen.getByText('Escribe al menos 2 letras')).toBeInTheDocument();
    expect(searchLinkableVariants).not.toHaveBeenCalled();
  });

  it('al escribir 2+ letras busca (con espera) y lista; lo ya enlazado no se puede marcar', async () => {
    const u = user();
    mount();
    await u.type(searchBox(), 'ch');
    expect(await screen.findByText('Chocolatina')).toBeInTheDocument();
    await waitFor(() => expect(last(vi.mocked(searchLinkableVariants).mock.calls)[1]).toMatchObject({ search: 'ch', page: 1 }));
    expect(screen.getByText('3 resultados')).toBeInTheDocument();
    expect(screen.getByText('Ya enlazado')).toBeInTheDocument();
    expect(screen.getByText('2 proveedores')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Gomitas/ })).toBeDisabled();
  });

  // DEFECTO REAL (documentado, no corregido aquí): SupplierLinkPicker.tsx calcula `blockedReason` con el texto
  // CRUDO (searchInput) pero `filter.search` usa el texto con retraso (useDebounce, 300 ms). Al escribir la 2.ª letra
  // se lanza una consulta SIN ningún filtro (search/category/only_unassigned indefinidos) antes de la de «ch».
  it.fails('DEFECTO: al escribir 2 letras NO debería salir una consulta sin ningún filtro durante la espera', async () => {
    const u = user();
    mount();
    await u.type(searchBox(), 'ch');
    await waitFor(() => expect(last(vi.mocked(searchLinkableVariants).mock.calls)[1]).toMatchObject({ search: 'ch' }));
    const unfiltered = vi.mocked(searchLinkableVariants).mock.calls.filter(([, f]) => !f?.search && f?.category_id === undefined && !f?.only_unassigned);
    expect(unfiltered).toHaveLength(0);
  });

  it('elegir categoría busca sin texto y «Solo sin proveedor» viaja en el filtro', async () => {
    const u = user();
    mount();
    await screen.findByRole('option', { name: 'Dulces' });
    await u.selectOptions(screen.getByLabelText('Filtrar por categoría'), '4');
    await waitFor(() => expect(searchLinkableVariants).toHaveBeenCalled());
    expect(last(vi.mocked(searchLinkableVariants).mock.calls)[1]).toMatchObject({ category_id: 4 });
    await u.click(screen.getByRole('checkbox', { name: /Solo productos sin proveedor/ }));
    await waitFor(() => expect(last(vi.mocked(searchLinkableVariants).mock.calls)[1]).toMatchObject({ only_unassigned: true }));
  });

  it('marcar productos, ver chips, quitar uno con ×, vaciar, y guardar manda solo los ids marcados', async () => {
    const u = user();
    const { onNotify, onSaved } = mount();
    await u.type(searchBox(), 'ch');
    await u.click(await screen.findByRole('checkbox', { name: /Chocolatina/ }));
    await u.click(screen.getByRole('checkbox', { name: /Caramelo/ }));
    expect(screen.getByText('2 seleccionados')).toBeInTheDocument();
    const chips = screen.getByLabelText('Productos seleccionados');
    await u.click(within(chips).getByRole('button', { name: /Quitar Caramelo/ }));
    expect(screen.getByText('1 seleccionados')).toBeInTheDocument();
    await u.click(screen.getByRole('checkbox', { name: /Caramelo/ }));
    await u.click(screen.getByRole('button', { name: 'Guardar 2 enlaces' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith([1, 2]));
    expect(vi.mocked(linkSupplierVariants).mock.calls[0][0]).toBe(9);
    expect(vi.mocked(linkSupplierVariants).mock.calls[0][1]).toMatchObject({ variant_ids: [1, 2] });
    expect(onNotify).toHaveBeenCalledWith('2 productos enlazados', 'success');
  });

  it('doble clic en «Guardar» enlaza UNA sola vez', async () => {
    const u = user();
    let finish!: (value: never) => void;
    vi.mocked(linkSupplierVariants).mockImplementation(() => new Promise(resolve => { finish = resolve as never; }));
    mount();
    await u.type(searchBox(), 'ch');
    await u.click(await screen.findByRole('checkbox', { name: /Chocolatina/ }));
    await u.dblClick(screen.getByRole('button', { name: 'Guardar 1 enlaces' }));
    expect(linkSupplierVariants).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', { name: 'Guardando…' })).toBeDisabled();
    finish({ linked: 1, already_linked: 0 } as never);
  });

  it('si guardar falla muestra el error, no cierra y deja reintentar', async () => {
    const u = user();
    vi.mocked(linkSupplierVariants).mockRejectedValueOnce(new Error('Proveedor inactivo'));
    const { onSaved } = mount();
    await u.type(searchBox(), 'ch');
    await u.click(await screen.findByRole('checkbox', { name: /Chocolatina/ }));
    await u.click(screen.getByRole('button', { name: 'Guardar 1 enlaces' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Proveedor inactivo');
    expect(onSaved).not.toHaveBeenCalled();
    await u.click(screen.getByRole('button', { name: 'Guardar 1 enlaces' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith([1]));
  });

  it('«Seleccionar todos los resultados» trae todos los ids del servidor y avisa si se truncó', async () => {
    const u = user();
    vi.mocked(listLinkableVariantIds).mockResolvedValue({ ids: [1, 2, 5], truncated: true } as never);
    mount();
    await u.type(searchBox(), 'ch');
    await u.click(await screen.findByRole('button', { name: 'Seleccionar todos los resultados (3)' }));
    expect(await screen.findByText('Se seleccionaron los primeros 500 resultados.')).toBeInTheDocument();
    expect(screen.getByText('3 seleccionados')).toBeInTheDocument();
    expect(vi.mocked(listLinkableVariantIds).mock.calls[0][1]).not.toHaveProperty('page');
  });

  it('un error de búsqueda se muestra con role=alert y Guardar sigue apagado sin selección', async () => {
    const u = user();
    vi.mocked(searchLinkableVariants).mockRejectedValue(new Error('Sin conexión'));
    mount();
    await u.type(searchBox(), 'ch');
    expect(await screen.findByText(/No se pudieron buscar productos: Sin conexión/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Guardar 0 enlaces' })).toBeDisabled();
  });

  it('Cancelar y la tecla Escape cierran', async () => {
    const u = user();
    const { onClose } = mount();
    await u.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await u.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
