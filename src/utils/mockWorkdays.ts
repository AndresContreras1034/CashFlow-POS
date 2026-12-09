import { validateWorkday } from './workday';
import lauraDec6Json from './mock-data/jornada-laura.json';
import andresDec6Json from './mock-data/jornada-andres.json';
import type { CatalogEntry, WorkdayExport } from '../types/workforce';

export const MOCK_CATALOG: CatalogEntry[] = [
  { barcode: '7700000000012', name: 'Dolex 500 mg x 10', stock: 40 },
  { barcode: '7700000000029', name: 'Pony Malta lata 330 ml', stock: 25 },
  { barcode: '7700000000036', name: 'Bon Bon Bum fresa', stock: 60 },
  { barcode: '7700000000043', name: 'Gomitas Trululu 80 g', stock: 10 },
  { barcode: '7700000000050', name: 'Papas Margarita 105 g', stock: 8 },
  { barcode: '7700000000067', name: 'De Todito 45 g', stock: 30 },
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
