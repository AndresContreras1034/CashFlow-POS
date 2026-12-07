import { validateWorkday } from './workday';
import lauraDec6Json from './mock-data/jornada-laura.json';
import andresDec6Json from './mock-data/jornada-andres.json';
import type { CatalogEntry, WorkdayExport } from '../types/workforce';

export const MOCK_CATALOG: CatalogEntry[] = [
  { barcode: '7700000000012', name: 'Gaseosa 1.5 L', stock: 40 },
  { barcode: '7700000000029', name: 'Papas 150 g', stock: 25 },
  { barcode: '7700000000036', name: 'Agua 600 ml', stock: 60 },
  { barcode: '7700000000043', name: 'Galletas x12', stock: 10 },
  { barcode: '7700000000050', name: 'Jugo 1 L', stock: 8 },
  { barcode: '7700000000067', name: 'Maní salado', stock: 30 },
];

function requireMockWorkday(raw: unknown): WorkdayExport {
  const result = validateWorkday(raw);
  if (!result.workday) {
    throw new Error(`Jornada mock inválida: ${result.errors.join('; ')}`);
  }
  return result.workday;
}

export const MOCK_INITIAL_WORKDAYS: WorkdayExport[] = [
  requireMockWorkday(lauraDec6Json),
  requireMockWorkday(andresDec6Json),
];
