import { describe, expect, it } from 'vitest';
import {
  canApplyImport,
  IMPORT_EXAMPLE,
  importTextBlockedReason,
  linkStatusLabel,
  MAX_IMPORT_ROWS,
  orderedRows,
  previewSummary,
  resultMessage,
  rowErrorText,
  supplierStatusLabel,
} from './supplierImport';
import type { SupplierImportPreview, SupplierImportResult, SupplierImportRow } from '../types/suppliers';

const row = (over: Partial<SupplierImportRow> = {}): SupplierImportRow => ({
  line: 2,
  supplier: 'Dulces del Norte',
  phone: null,
  product_code: 'GOM-1',
  product_name: 'Gomitas',
  supplier_status: 'new',
  link_status: 'new',
  error: null,
  ...over,
});

const preview = (over: Partial<SupplierImportPreview> = {}): SupplierImportPreview => ({
  rows: [row()],
  new_suppliers: 1,
  existing_suppliers: 0,
  new_links: 1,
  existing_links: 0,
  error_rows: 0,
  can_apply: true,
  ...over,
});

describe('importación de proveedores: texto', () => {
  it('sin texto no se puede revisar', () => {
    expect(importTextBlockedReason('')).toMatch(/Pega la lista/);
    expect(importTextBlockedReason('   \n  ')).toMatch(/Pega la lista/);
  });
  it('el ejemplo es válido y respeta el formato proveedor,telefono,producto_codigo', () => {
    expect(importTextBlockedReason(IMPORT_EXAMPLE)).toBeNull();
    expect(IMPORT_EXAMPLE.split('\n')[0]).toBe('proveedor,telefono,producto_codigo');
  });
  it('demasiadas filas o demasiado texto: pide dividir la lista', () => {
    const many = Array.from({ length: MAX_IMPORT_ROWS + 5 }, (_, i) => `P${i},,A${i}`).join('\n');
    expect(importTextBlockedReason(many)).toMatch(/Máximo 2000 filas/);
    expect(importTextBlockedReason('x'.repeat(1_000_001))).toMatch(/1 MB/);
  });
});

describe('importación de proveedores: vista previa', () => {
  it('resume nuevos / ya existentes / con error en español, con singular y plural', () => {
    expect(previewSummary(preview())).toBe(
      '1 proveedor nuevo · 0 ya existen · 1 vínculo nuevo · 0 vínculos ya existen u omitidos',
    );
    expect(previewSummary(preview({ new_suppliers: 3, existing_suppliers: 1, new_links: 5, existing_links: 2, error_rows: 2, can_apply: false })))
      .toBe('3 proveedores nuevos · 1 ya existe · 5 vínculos nuevos · 2 vínculos ya existen u omitidos · 2 filas con error');
    expect(previewSummary(preview({ error_rows: 1 }))).toContain('1 fila con error');
  });

  it('las filas con error van primero y cada error es legible con su línea', () => {
    const rows = [
      row({ line: 2 }),
      row({ line: 3, supplier: 'Sur', error: 'No existe ningún producto con el código «X»', link_status: 'invalid' }),
      row({ line: 4 }),
      row({ line: 5, supplier: '', error: 'Falta el nombre del proveedor' }),
    ];
    const ordered = orderedRows(rows);
    expect(ordered.map(r => r.line)).toEqual([3, 5, 2, 4]);
    expect(rowErrorText(ordered[0])).toBe('Línea 3 · Sur: No existe ningún producto con el código «X»');
    expect(rowErrorText(ordered[1])).toBe('Línea 5: Falta el nombre del proveedor');
  });

  it('etiquetas de estado', () => {
    expect(supplierStatusLabel('new')).toBe('Proveedor nuevo');
    expect(supplierStatusLabel('existing')).toBe('Ya existe');
    expect(supplierStatusLabel('inactive')).toBe('Desactivado');
    expect(linkStatusLabel('existing')).toBe('Ya vinculado');
    expect(linkStatusLabel('duplicate')).toBe('Repetido en la lista');
    expect(linkStatusLabel('none')).toBe('Sin producto');
  });

  it('solo se aplica lo previsualizado, sin errores y con el texto sin cambios', () => {
    expect(canApplyImport(null, null, 'a')).toBe(false);
    expect(canApplyImport(preview(), 'a', 'a')).toBe(true);
    expect(canApplyImport(preview(), 'a', 'a\nb')).toBe(false);
    expect(canApplyImport(preview({ can_apply: false, error_rows: 1 }), 'a', 'a')).toBe(false);
  });
});

describe('importación de proveedores: resultado visible', () => {
  const result = (over: Partial<SupplierImportResult> = {}): SupplierImportResult => ({
    applied: true,
    suppliers_created: 2,
    suppliers_skipped: 1,
    links_created: 5,
    links_skipped: 3,
    preview: preview(),
    ...over,
  });

  it('dice cuántos proveedores y vínculos creó y omitió', () => {
    expect(resultMessage(result())).toBe(
      'Proveedores: 2 creados, 1 omitidos (ya existían) · Vínculos: 5 creados, 3 omitidos (ya existían o repetidos)',
    );
  });
  it('repetir la importación: todo omitido', () => {
    expect(resultMessage(result({ suppliers_created: 0, links_created: 0 }))).toContain('0 creados');
  });
  it('lote con errores: no se aplicó nada y lo dice', () => {
    const text = resultMessage(result({ applied: false, preview: preview({ error_rows: 3, can_apply: false }) }));
    expect(text).toBe('No se aplicó nada: 3 filas tienen error. Corrígelas y vuelve a intentar');
  });
});
