import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  countOpenSaleEdits: vi.fn(), listPendingSales: vi.fn(), listDeliveryResultRejections: vi.fn(),
  countPendingSellerReturnReports: vi.fn(), listRejectedSellerReturnReports: vi.fn(), listFiados: vi.fn(),
  listRejectedFiadoImports: vi.fn(), getDriveStatus: vi.fn(), getShortages: vi.fn(),
}));
vi.mock('./saleEdits.service', () => ({ countOpenSaleEdits: mocks.countOpenSaleEdits }));
vi.mock('./workdayImport.service', () => ({ listPendingSales: mocks.listPendingSales }));
vi.mock('./deliveryResults.service', () => ({ listDeliveryResultRejections: mocks.listDeliveryResultRejections }));
vi.mock('./sellerReports.service', () => ({
  countPendingSellerReturnReports: mocks.countPendingSellerReturnReports,
  listRejectedSellerReturnReports: mocks.listRejectedSellerReturnReports,
}));
vi.mock('./fiados.service', () => ({ listFiados: mocks.listFiados, listRejectedFiadoImports: mocks.listRejectedFiadoImports }));
vi.mock('./driveSync.service', () => ({ getDriveStatus: mocks.getDriveStatus }));
vi.mock('./suppliers.service', () => ({ getShortages: mocks.getShortages }));

import { loadTodoSnapshot } from './todoInbox.service';

beforeEach(() => {
  mocks.countOpenSaleEdits.mockResolvedValue(3);
  mocks.listPendingSales.mockResolvedValue([{}, {}]);
  mocks.listDeliveryResultRejections.mockResolvedValue([{}]);
  mocks.countPendingSellerReturnReports.mockResolvedValue(5);
  mocks.listRejectedSellerReturnReports.mockResolvedValue([]);
  mocks.listFiados.mockResolvedValue({ data: [{}, {}, {}, {}], workers: [], truncated: false });
  mocks.listRejectedFiadoImports.mockResolvedValue([{}]);
  mocks.getDriveStatus.mockResolvedValue({ ready: 2, errors: 1, rejected: 1, unreadable: 1 });
  mocks.getShortages.mockResolvedValue({ summary: { products: 6 }, items: [] });
});

describe('loadTodoSnapshot', () => {
  it('reutiliza los comandos existentes y arma los contadores', async () => {
    const snap = await loadTodoSnapshot('2026-12-23');
    expect(snap.failed).toEqual([]);
    expect(snap.counts).toEqual({
      saleEdits: 3, pendingSales: 2, deliveryResults: 1, returnReports: 5, rejectedReturnReports: 0,
      overdueFiados: 4, rejectedFiados: 1, workdaysToImport: 2, workdaysRejected: 3, shortages: null,
    });
    expect(mocks.listFiados).toHaveBeenCalledWith({ today: '2026-12-23', status: 'overdue' });
  });

  it('si una consulta falla, las demás siguen y la fallida queda «sin consultar»', async () => {
    mocks.countOpenSaleEdits.mockRejectedValue(new Error('boom'));
    mocks.getDriveStatus.mockRejectedValue(new Error('sin drive'));
    const snap = await loadTodoSnapshot('2026-12-23');
    expect(snap.counts.saleEdits).toBeNull();
    expect(snap.counts.workdaysToImport).toBeNull();
    expect(snap.counts.workdaysRejected).toBeNull();
    expect(snap.counts.pendingSales).toBe(2);
    expect(snap.failed).toEqual(expect.arrayContaining(['saleEdits', 'workdaysToImport', 'workdaysRejected']));
  });

  it('avisa cuando la lista de fiados vencidos llegó cortada', async () => {
    mocks.listFiados.mockResolvedValue({ data: new Array(2000).fill({}), workers: [], truncated: true });
    const snap = await loadTodoSnapshot('2026-12-23');
    expect(snap.truncated.overdueFiados).toBe(true);
  });
});
