// @vitest-environment jsdom
// Lo técnico de la sincronización está oculto hasta tocar 7 veces «Sincronización».
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actAsAndroid, setupDom, user } from '../../test/dom';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: vi.fn(async () => 'AB12-HUELLA') }));
vi.mock('../../services/mobileApp.service', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/mobileApp.service')>()),
  getPendingSummary: vi.fn(async () => ({ sales: 0, reports: 0, returnReports: 0, deliveryResults: 0, unconfirmed: [] })),
  listReports: vi.fn(async () => []),
}));

import { patchRelayState } from '../../utils/relayState';
import { patchSyncState } from '../../utils/driveSync';
import { resetAdvancedSync } from './advancedSync';
import { SyncFolderCard } from './SyncFolderCard';
import { SyncTransportCard } from './SyncTransportCard';

setupDom();
beforeEach(() => { actAsAndroid(); resetAdvancedSync(); });

const cards = () => render(<><SyncTransportCard /><SyncFolderCard /></>);
const hidden = () => [/Olvidar el relé/, /Vincular con un código de alta/, /Huella de este celular/, /Relé vinculado/, /Desconectar/, /Drive \+ Relé/];

describe('tarjetas de sincronización', () => {
  it('conectado: solo estado, pendientes, sincronizar y errores; 7 toques muestran lo técnico', async () => {
    patchRelayState({ baseUrl: 'https://rele.invalid', deviceId: 'd', transport: 'both' });
    patchSyncState({ folderUri: 'uri', folderName: 'Drive', lastDownloadError: 'No hay internet' });
    cards();
    expect(screen.getByText('Este celular está conectado. Todo se envía y se recibe solo.')).toBeInTheDocument();
    expect(screen.getByText('Pendientes por enviar: 0')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sincronizar ahora' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('No hay internet');
    for (const text of hidden()) expect(screen.queryByText(text)).not.toBeInTheDocument();
    const title = screen.getByRole('heading', { name: 'Sincronización' });
    const tap = user();
    for (let i = 0; i < 6; i += 1) await tap.click(title);
    expect(screen.queryByText(/Olvidar el relé/)).not.toBeInTheDocument();
    await tap.click(title);
    expect(screen.getByRole('button', { name: 'Olvidar el relé' })).toBeInTheDocument();
    expect(screen.getByText(/Relé vinculado/)).toBeInTheDocument();
    expect(await screen.findByText(/AB12-HUELLA/)).toBeInTheDocument();
  });

  it('sin ninguna conexión: se ve lo mínimo para conectar, sin lo demás', () => {
    cards();
    expect(screen.getByText('Este celular no está conectado todavía.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Conectar con Drive' })).toBeInTheDocument();
    expect(screen.getByText(/Pega aquí tu código de vinculación/)).toBeInTheDocument();
    for (const text of hidden()) expect(screen.queryByText(text)).not.toBeInTheDocument();
  });
});
