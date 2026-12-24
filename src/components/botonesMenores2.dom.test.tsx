// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../test/dom';

vi.mock('../utils/sound', () => ({ playSound: vi.fn() }));
vi.mock('../utils/confirm', () => ({ askConfirm: vi.fn().mockResolvedValue(true), runIfConfirmed: vi.fn() }));
vi.mock('../services/inventory.service', () => ({
  createCategory: vi.fn(), updateCategory: vi.fn(), listProducts: vi.fn().mockResolvedValue({ total: 0 }),
}));

import * as inventory from '../services/inventory.service';
import { CategoryManager } from './inventory/CategoryManager';
import { SecretField } from './backup/SecretField';

setupDom();

describe('botones menores (segunda pasada 2)', () => {
  it('SecretField: Enter repetido guarda UNA vez; el botón queda ocupado', async () => {
    const u = user();
    let finish!: (ok: boolean) => void;
    const onSave = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve; }));
    render(<SecretField id="k" label="Clave" isSet={false} onSave={onSave} />);
    await u.type(screen.getByLabelText(/Clave/), 'secreto{Enter}{Enter}');
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', { name: /Guardando…/ })).toBeDisabled();
    finish(true);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Guardar' })).toBeDisabled()); // campo limpio
  });

  it('Categorías: doble clic en «Crear» crea UNA vez y muestra el resultado; el error sale junto al botón', async () => {
    const u = user();
    let finish!: () => void;
    vi.mocked(inventory.createCategory).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({} as never); }));
    const onChanged = vi.fn().mockResolvedValue(undefined);
    render(<CategoryManager categories={[]} onClose={vi.fn()} onChanged={onChanged} onShow={vi.fn()} />);
    await u.type(screen.getByLabelText('Nombre de la nueva categoría'), 'Helados');
    await u.dblClick(screen.getByRole('button', { name: 'Crear' }));
    expect(inventory.createCategory).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', { name: /Guardando…/ })).toBeDisabled();
    finish();
    expect(await screen.findByText('Categoría «Helados» creada.')).toBeInTheDocument();

    vi.mocked(inventory.createCategory).mockRejectedValueOnce(new Error('Ya existe'));
    await u.type(screen.getByLabelText('Nombre de la nueva categoría'), 'Helados');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Crear' })).toBeEnabled());
    await u.click(screen.getByRole('button', { name: 'Crear' }));
    expect(await screen.findByText(/Ya existe/)).toBeInTheDocument();
  });
});
