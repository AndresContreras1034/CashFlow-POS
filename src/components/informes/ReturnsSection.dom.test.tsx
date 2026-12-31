// @vitest-environment jsdom
// Pantalla de devoluciones con interacción real (jsdom): campo decimal solo con `fractionalSales` + línea fraccionaria/«Caja»;
// con la capacidad apagada o líneas enteras la pantalla es IDÉNTICA a la de siempre.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actAsAndroid, setupDom, user } from '../../test/dom';
import { ALL_CAPABILITIES, type PcCapabilities } from '../../utils/pcCapabilities';
import type { SaleOption } from '../../utils/returnReports';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }));
vi.mock('../../services/mobileApp.service', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/mobileApp.service')>()),
  listReturnReports: vi.fn(),
  listSalesForReturn: vi.fn(),
  saveReturnReport: vi.fn(),
  deleteReturnReport: vi.fn(),
  searchCatalog: vi.fn(),
  getCapabilities: vi.fn(),
  getPcDecimals: vi.fn(),
}));

import {
  getCapabilities, getPcDecimals, listReturnReports, listSalesForReturn, saveReturnReport, searchCatalog,
} from '../../services/mobileApp.service';
import { ReturnsSection } from './ReturnsSection';

// Pantalla pesada en jsdom: con la maquina cargada 5 s no alcanzan (fallo por tiempo, no por logica).
vi.setConfig({ testTimeout: 20000 });

setupDom();

const stores = [{ id: 'T1', name: 'La Esquina', address: 'Calle 1', municipality: 'Cota', coordinates: [4.8, -74.1] as [number, number] }];
const ON: PcCapabilities = { ...ALL_CAPABILITIES, fractionalSales: true };
const OFF: PcCapabilities = { ...ALL_CAPABILITIES, fractionalSales: false };

const sale = (lines: SaleOption['lines']): SaleOption => ({ saleLocalId: 5, createdAt: '2026-12-22T15:00:00.000Z', total: 0, lines });
// Queso: vendido 0,75 (fraccionario). Gomitas: 5 enteras. Panela: 2 enteras de una variante «Caja».
const fractionalSale = sale([
  { productId: 'Q', name: 'Queso', quantity: 1, quantity_milli: 750, unitPrice: 333_300, fractional: true },
  { productId: 'G', name: 'Gomitas', quantity: 5, unitPrice: 100_000 },
  { productId: 'P', name: 'Panela', quantity: 2, unitPrice: 100_000, fractional: true },
]);

beforeEach(() => {
  actAsAndroid();
  vi.mocked(getCapabilities).mockResolvedValue(ON);
  vi.mocked(getPcDecimals).mockResolvedValue(0);
  vi.mocked(listReturnReports).mockResolvedValue([]);
  vi.mocked(listSalesForReturn).mockResolvedValue([fractionalSale]);
  vi.mocked(searchCatalog).mockResolvedValue([]);
  vi.mocked(saveReturnReport).mockResolvedValue(undefined as never);
});

type U = ReturnType<typeof user>;
async function openSale(u: U) {
  render(<ReturnsSection worker={{ id: 'w1', name: 'Andrés' }} stores={stores} />);
  await u.click(await screen.findByRole('button', { name: /Nuevo informe de devolución/ }));
  await u.click(await screen.findByRole('button', { name: /La Esquina/ }));
  await screen.findByRole('option', { name: /Venta #5/ });
  await u.selectOptions(screen.getByLabelText('Venta de origen'), '5');
  await u.selectOptions(screen.getByLabelText('Motivo'), 'damaged');
}
const addProduct = (u: U, name: RegExp) => screen.findByRole('button', { name }).then(button => u.click(button));
const saved = () => vi.mocked(saveReturnReport).mock.calls[0][0];

describe('guardar el informe', () => {
  it('dos toques seguidos guardan un solo informe', async () => {
    const u = user();
    await openSale(u);
    await addProduct(u, /Queso · se pueden devolver 0,75/);
    const form = screen.getByRole('button', { name: 'Guardar informe' }).closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(saveReturnReport).toHaveBeenCalled());
    await screen.findByText(/Informe guardado en el celular/);
    expect(saveReturnReport).toHaveBeenCalledTimes(1);
  });
});

describe('devoluciones en fracciones (capacidad encendida)', () => {
  it('devolver 0,25 de 0,75: campo decimal, importe con lineAmount y se guarda 0,25 exacto', async () => {
    const u = user();
    await openSale(u);
    expect(await screen.findByRole('button', { name: 'Queso · se pueden devolver 0,75' })).toBeInTheDocument();
    await addProduct(u, /Queso · se pueden devolver 0,75/);
    const field = await screen.findByRole('textbox', { name: /Cantidad de Queso/ });
    expect(field).toHaveValue('0,75'); // empieza en lo que queda (menos de 1)
    await u.clear(field);
    await u.type(field, '0,25{Enter}');
    await waitFor(() => expect(field).toHaveValue('0,25'));
    expect(screen.getByText(/0,25 × .*3\.333.* = .*833/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Guardar informe' }));
    await waitFor(() => expect(saveReturnReport).toHaveBeenCalledTimes(1));
    expect(saved().items).toEqual([{ productId: 'Q', name: 'Queso', quantity: 1, quantity_milli: 250 }]);
  });

  it('intentar devolver más de lo vendido: error visible (role alert) y el renglón conserva su cantidad', async () => {
    const u = user();
    await openSale(u);
    await addProduct(u, /Queso · se pueden devolver 0,75/);
    const field = await screen.findByRole('textbox', { name: /Cantidad de Queso/ });
    await u.clear(field);
    await u.type(field, '0,8{Enter}');
    expect(await screen.findByText('De «Queso» solo se pueden devolver 0,75 de esa venta.')).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    // El atajo «1» también supera el tope y no cambia nada.
    await u.click(screen.getByRole('button', { name: 'Poner 1' }));
    expect(await screen.findAllByText('De «Queso» solo se pueden devolver 0,75 de esa venta.')).not.toHaveLength(0);
    await u.click(screen.getByRole('button', { name: 'Guardar informe' }));
    await waitFor(() => expect(saveReturnReport).toHaveBeenCalledTimes(1));
    expect(saved().items).toEqual([{ productId: 'Q', name: 'Queso', quantity: 1, quantity_milli: 750 }]);
  });

  it('devolver todo (0,75) y los atajos ½ ¼ ⅛ ponen la cantidad con feedback del botón', async () => {
    const u = user();
    await openSale(u);
    await addProduct(u, /Queso · se pueden devolver 0,75/);
    const field = await screen.findByRole('textbox', { name: /Cantidad de Queso/ });
    await u.click(screen.getByRole('button', { name: 'Poner 0,5' }));
    await waitFor(() => expect(field).toHaveValue('0,5'));
    await u.click(screen.getByRole('button', { name: 'Poner 0,125' }));
    await waitFor(() => expect(field).toHaveValue('0,125'));
    await u.clear(field);
    await u.type(field, '0,75{Enter}');
    await waitFor(() => expect(field).toHaveValue('0,75'));
    await u.click(screen.getByRole('button', { name: 'Guardar informe' }));
    await waitFor(() => expect(saveReturnReport).toHaveBeenCalledTimes(1));
    expect(saved().items).toEqual([{ productId: 'Q', name: 'Queso', quantity: 1, quantity_milli: 750 }]);
  });

  it('variante «Caja» vendida entera (2): admite 0,5, pero no más de 2; las líneas enteras sin Caja siguen con enteros', async () => {
    const u = user();
    await openSale(u);
    await addProduct(u, /Panela · se pueden devolver 2/);
    const field = await screen.findByRole('textbox', { name: /Cantidad de Panela/ });
    expect(field).toHaveValue('1');
    await u.clear(field);
    await u.type(field, '0,5{Enter}');
    await waitFor(() => expect(field).toHaveValue('0,5'));
    await u.clear(field);
    await u.type(field, '2,5{Enter}');
    expect(await screen.findByText('De «Panela» solo se pueden devolver 2 de esa venta.')).toBeInTheDocument();
    // Gomitas (entera, no Caja): campo numérico de siempre, sin atajos decimales propios.
    await addProduct(u, /Gomitas · se pueden devolver 5/);
    const gomitas = screen.getByRole('spinbutton', { name: 'Cantidad de Gomitas' });
    expect(gomitas).toHaveAttribute('type', 'number');
    expect(screen.queryByRole('textbox', { name: /Cantidad de Gomitas/ })).not.toBeInTheDocument();
  });

  it('los botones del campo decimal dan feedback (−, +, atajos son ActionButton con animación y mensaje accesible)', async () => {
    const u = user();
    await openSale(u);
    await addProduct(u, /Panela · se pueden devolver 2/);
    const plus = await screen.findByRole('button', { name: 'Aumentar cantidad' });
    await u.click(plus);
    const field = screen.getByRole('textbox', { name: /Cantidad de Panela/ });
    await waitFor(() => expect(field).toHaveValue('2'));
    expect(plus.className).toContain('action-btn');
    await u.click(plus); // pasa el tope: el botón muestra el error, no cambia la cantidad
    await waitFor(() => expect(plus.className).toContain('action-btn--error'));
    expect(field).toHaveValue('2');
    const group = screen.getByRole('group', { name: 'Cantidades rápidas' });
    expect(within(group).getAllByRole('button')).toHaveLength(4);
  });
});

describe('devoluciones con la capacidad APAGADA o líneas enteras (idéntico a hoy)', () => {
  it('con `fractionalSales` apagada no aparece el campo decimal ni los atajos, aun en variante «Caja»', async () => {
    vi.mocked(getCapabilities).mockResolvedValue(OFF);
    const u = user();
    await openSale(u);
    await addProduct(u, /Panela · se pueden devolver 2/);
    expect(await screen.findByRole('spinbutton', { name: 'Cantidad de Panela' })).toHaveAttribute('type', 'number');
    expect(screen.queryByRole('textbox', { name: /Cantidad de/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Cantidades rápidas' })).not.toBeInTheDocument();
    // Queso (0,75 → floor 0): como hoy, no se puede agregar.
    expect(screen.getByRole('button', { name: /Queso · se pueden devolver 0/ })).toBeDisabled();
    await u.click(screen.getByRole('button', { name: 'Guardar informe' }));
    await waitFor(() => expect(saveReturnReport).toHaveBeenCalledTimes(1));
    expect(saved().items).toEqual([{ productId: 'P', name: 'Panela', quantity: 1 }]);
  });

  it('el HTML del formulario es el MISMO con la capacidad apagada, traiga o no la venta los datos nuevos (unitPrice/fractional)', async () => {
    vi.mocked(getCapabilities).mockResolvedValue(OFF);
    const plain = sale([
      { productId: 'G', name: 'Gomitas', quantity: 5 },
      { productId: 'P', name: 'Panela', quantity: 2 },
    ]);
    const rich = sale([
      { productId: 'G', name: 'Gomitas', quantity: 5, unitPrice: 100_000 },
      { productId: 'P', name: 'Panela', quantity: 2, unitPrice: 100_000, fractional: true },
    ]);
    const snapshots: string[] = [];
    for (const option of [plain, rich]) {
      vi.mocked(listSalesForReturn).mockResolvedValue([option]);
      const u = user();
      const { container, unmount } = render(<ReturnsSection worker={{ id: 'w1', name: 'Andrés' }} stores={stores} />);
      await u.click(await screen.findByRole('button', { name: /Nuevo informe de devolución/ }));
      await u.click(await screen.findByRole('button', { name: /La Esquina/ }));
      await screen.findByRole('option', { name: /Venta #5/ });
      await u.selectOptions(screen.getByLabelText('Venta de origen'), '5');
      await u.selectOptions(screen.getByLabelText('Motivo'), 'damaged');
      await addProduct(u, /Panela · se pueden devolver 2/);
      await addProduct(u, /Gomitas · se pueden devolver 5/);
      await u.click(screen.getByRole('button', { name: 'Más Panela' }));
      snapshots.push(container.innerHTML);
      unmount();
    }
    expect(snapshots[0]).toBe(snapshots[1]);
    expect(snapshots[0]).toContain('type="number"');
    expect(snapshots[0]).not.toContain('qty-field');
  });

  it('encendida pero líneas enteras sin Caja: enteros como siempre (mismo campo numérico)', async () => {
    vi.mocked(listSalesForReturn).mockResolvedValue([sale([{ productId: 'G', name: 'Gomitas', quantity: 5, unitPrice: 100_000 }])]);
    const u = user();
    await openSale(u);
    await addProduct(u, /Gomitas · se pueden devolver 5/);
    expect(await screen.findByRole('spinbutton', { name: 'Cantidad de Gomitas' })).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Más Gomitas' }));
    await u.click(screen.getByRole('button', { name: 'Guardar informe' }));
    await waitFor(() => expect(saveReturnReport).toHaveBeenCalledTimes(1));
    expect(saved().items).toEqual([{ productId: 'G', name: 'Gomitas', quantity: 2 }]);
  });
});
