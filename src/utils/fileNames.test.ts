import { describe, expect, it } from 'vitest';
import { fileMoment, fileName, fileSlug } from './fileNames';

describe('file names', () => {
  it('drops accents and characters that a file system rejects', () => {
    expect(fileSlug(' Tienda Ñoño: "La 2ª" / sur? ')).toBe('Tienda-Nono-La-2-sur');
    expect(fileSlug('???')).toBe('');
    expect(fileSlug('a'.repeat(39) + ' b').length).toBe(39);
  });

  it('joins type, date and names, skipping empty ones', () => {
    expect(fileName('Configuracion', '2026-12-15', 'json', 'Juan Pérez')).toBe('Configuracion_2026-12-15_Juan-Perez.json');
    expect(fileName('Inventario', '2026-12-15', 'xlsx', '')).toBe('Inventario_2026-12-15.xlsx');
    expect(fileName('Factura', '2026-12-15', 'pdf', 'Tienda Sur', 'W1-7')).toBe('Factura_2026-12-15_Tienda-Sur_W1-7.pdf');
  });

  it('writes the local moment', () => {
    expect(fileMoment(new Date(2026, 11, 5, 8, 7))).toBe('2026-12-05_08-07');
  });
});
