// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';

vi.mock('../../services/inventory.service', () => ({ generateInternalBarcode: vi.fn() }));
vi.mock('./VariantPresentations', () => ({ VariantPresentations: () => null }));

import { generateInternalBarcode } from '../../services/inventory.service';
import { VariantForm } from './VariantForm';
import type { ProductVariant } from '../../types';

setupDom();

const variant = (extra: Partial<ProductVariant> = {}): ProductVariant => ({
  id: 1, product_id: 7, attributes: { Tamaño: 'Caja' }, price: 200000, cost: 120000, stock: 2, stock_min: 1,
  allow_negative: true, is_active: true, created_at: '', updated_at: '', ...extra,
});

const fill = async (u: ReturnType<typeof user>, attributes = 'Talla: M') => {
  await u.type(screen.getByPlaceholderText(/Sabor: Maní/), attributes);
};

describe('formulario de variante: casilla «Caja» (interacción real)', () => {
  it('sin «Caja» el stock viaja como entero (stock) y fractional=false', async () => {
    const u = user();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<VariantForm productId={7} onSubmit={onSubmit} onCancel={() => undefined} />);
    const caja = screen.getByRole('checkbox', { name: /^Caja/ });
    expect(caja).not.toBeChecked();
    await fill(u);
    await u.clear(screen.getByPlaceholderText('Ej: 28000'));
    await u.type(screen.getByPlaceholderText('Ej: 28000'), '1500');
    const stock = screen.getByPlaceholderText('0');
    await u.clear(stock);
    await u.type(stock, '12');
    await u.click(screen.getByRole('button', { name: 'Crear variante' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const [dto, extras] = onSubmit.mock.calls[0];
    expect(dto).toMatchObject({ product_id: 7, attributes: { Talla: 'M' }, fractional: false, stock: 12 });
    expect(dto).not.toHaveProperty('stock_milli');
    expect(extras).toBeUndefined();
  });

  it('con «Caja» encendida el stock «2,5» viaja exacto en milésimas (stock_milli = 2500)', async () => {
    const u = user();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<VariantForm productId={7} onSubmit={onSubmit} onCancel={() => undefined} />);
    const caja = screen.getByRole('checkbox', { name: /^Caja/ });
    await u.click(caja);
    expect(caja).toBeChecked();
    expect(screen.getAllByText('Sí').length).toBeGreaterThan(0);
    await fill(u);
    await u.clear(screen.getByPlaceholderText('Ej: 28000'));
    await u.type(screen.getByPlaceholderText('Ej: 28000'), '1500');
    const stock = screen.getByPlaceholderText('0');
    await u.clear(stock);
    await u.type(stock, '2,5');
    await u.click(screen.getByRole('button', { name: 'Crear variante' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const [dto] = onSubmit.mock.calls[0];
    expect(dto).toMatchObject({ fractional: true, stock_milli: 2500 });
    expect(dto).not.toHaveProperty('stock');
  });

  it('con «Caja» un stock con más de 3 decimales se rechaza y no se envía', async () => {
    const u = user();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<VariantForm productId={7} onSubmit={onSubmit} onCancel={() => undefined} />);
    await u.click(screen.getByRole('checkbox', { name: /^Caja/ }));
    await fill(u);
    await u.clear(screen.getByPlaceholderText('Ej: 28000'));
    await u.type(screen.getByPlaceholderText('Ej: 28000'), '1500');
    const stock = screen.getByPlaceholderText('0');
    await u.clear(stock);
    await u.type(stock, '1,2345');
    await u.click(screen.getByRole('button', { name: 'Crear variante' }));
    expect(document.querySelector('.form-error')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('el aviso de duplicado «Caja» + «Trae (unidades)» aparece solo si ambos están llenos', async () => {
    const u = user();
    render(<VariantForm productId={7} onSubmit={vi.fn()} onCancel={() => undefined} />);
    await u.click(screen.getByRole('checkbox', { name: /^Caja/ }));
    expect(screen.queryByText(/hacen casi lo mismo/)).not.toBeInTheDocument();
    await u.type(screen.getByLabelText(/¿Cuántas unidades trae\?/), '12');
    expect(screen.getByText(/hacen casi lo mismo/)).toBeInTheDocument();
  });

  it('«Trae (unidades)» solo acepta dígitos y manda packUnits aparte', async () => {
    const u = user();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<VariantForm productId={7} onSubmit={onSubmit} onCancel={() => undefined} />);
    await fill(u);
    await u.clear(screen.getByPlaceholderText('Ej: 28000'));
    await u.type(screen.getByPlaceholderText('Ej: 28000'), '900');
    await u.type(screen.getByLabelText(/¿Cuántas unidades trae\?/), '1a2');
    expect(screen.getByLabelText(/¿Cuántas unidades trae\?/)).toHaveValue('12');
    await u.click(screen.getByRole('button', { name: 'Crear variante' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][1]).toEqual({ packUnits: 12 });
  });

  it('validaciones: sin atributos y precio 0 no envían y muestran los dos errores', async () => {
    const u = user();
    const onSubmit = vi.fn();
    render(<VariantForm productId={7} onSubmit={onSubmit} onCancel={() => undefined} />);
    await u.click(screen.getByRole('button', { name: 'Crear variante' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText('Ingresa un precio válido mayor a 0')).toBeInTheDocument();
    expect(screen.getByText(/Agrega al menos un atributo/)).toBeInTheDocument();
  });

  it('editar una variante «Caja»: casilla encendida, stock «2,5» bloqueado y sin campo de unidades por caja', async () => {
    render(<VariantForm productId={7} variant={variant({ fractional: true, stock: 2, stock_milli: 2500 })} onSubmit={vi.fn()} onCancel={() => undefined} />);
    expect(screen.getByRole('checkbox', { name: /^Caja/ })).toBeChecked();
    const stock = screen.getByDisplayValue('2,5');
    expect(stock).toBeDisabled();
    expect(screen.queryByLabelText(/¿Cuántas unidades trae\?/)).not.toBeInTheDocument();
    expect(screen.getByText(/no se puede volver a unidades enteras/)).toBeInTheDocument();
  });

  it('editar y guardar manda is_active y NO manda stock (se cambia con Entrada/Salida/Ajuste)', async () => {
    const u = user();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<VariantForm productId={7} variant={variant()} onSubmit={onSubmit} onCancel={() => undefined} />);
    await u.click(screen.getByText('Activo'));
    await u.click(screen.getByRole('button', { name: 'Guardar variante' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const [dto] = onSubmit.mock.calls[0];
    expect(dto).toMatchObject({ is_active: false, fractional: false });
    expect(dto).not.toHaveProperty('stock');
    expect(dto).not.toHaveProperty('stock_milli');
  });

  it('con loading los botones se bloquean (sin doble envío) y «Cancelar» llama a onCancel', async () => {
    const u = user();
    const onCancel = vi.fn();
    const { rerender } = render(<VariantForm productId={7} onSubmit={vi.fn()} onCancel={onCancel} />);
    await u.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    rerender(<VariantForm productId={7} onSubmit={vi.fn()} onCancel={onCancel} loading />);
    expect(screen.getByRole('button', { name: /Guardando/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled();
  });

  it('«Generar código interno» rellena el código y desaparece el botón; si falla muestra el motivo', async () => {
    const u = user();
    vi.mocked(generateInternalBarcode).mockRejectedValueOnce('Sin permiso').mockResolvedValueOnce('2000000000015');
    render(<VariantForm productId={7} onSubmit={vi.fn()} onCancel={() => undefined} />);
    await u.click(screen.getByRole('button', { name: 'Generar código interno' }));
    expect(await screen.findByText('Sin permiso')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Generar código interno' }));
    expect(await screen.findByDisplayValue('2000000000015')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Generar código interno' })).not.toBeInTheDocument();
  });
});
