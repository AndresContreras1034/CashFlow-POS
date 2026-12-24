import { describe, expect, it } from 'vitest';
import type { CustomerImportPreview } from '../services/customers.service';
import {
  canApplyImport, importTextBlockedReason, orderedRows, previewSummary, resultMessage, statusLabel,
} from './customerImport';

const preview = (over: Partial<CustomerImportPreview> = {}): CustomerImportPreview => ({
  rows: [], new_customers: 2, existing_customers: 1, duplicate_rows: 0, error_rows: 0, can_apply: true, ...over,
});

describe('importar tiendas', () => {
  it('bloquea vacío, demasiado grande y demasiadas filas', () => {
    expect(importTextBlockedReason('  ')).toContain('Pega la lista');
    expect(importTextBlockedReason('a'.repeat(1_000_001))).toContain('1 MB');
    expect(importTextBlockedReason('x\n'.repeat(2002))).toContain('2000');
    expect(importTextBlockedReason('Tienda')).toBeNull();
  });

  it('resume la vista previa en singular y plural', () => {
    expect(previewSummary(preview({ new_customers: 1, existing_customers: 1 }))).toBe('1 tienda nueva · 1 ya existe');
    expect(previewSummary(preview({ duplicate_rows: 2, error_rows: 1 })))
      .toBe('2 tiendas nuevas · 1 ya existe · 2 repetidas en el archivo · 1 fila con error');
  });

  it('solo aplica lo mismo que se revisó y sin errores', () => {
    expect(canApplyImport(preview(), 'a', 'a')).toBe(true);
    expect(canApplyImport(preview(), 'a', 'b')).toBe(false);
    expect(canApplyImport(preview({ can_apply: false }), 'a', 'a')).toBe(false);
    expect(canApplyImport(null, null, 'a')).toBe(false);
  });

  it('pone primero las filas con error y explica el resultado', () => {
    const rows = [
      { line: 2, name: 'A', address: null, phone: null, status: 'new' as const, error: null },
      { line: 3, name: '', address: null, phone: null, status: 'invalid' as const, error: 'Falta el nombre' },
    ];
    expect(orderedRows(rows).map(r => r.line)).toEqual([3, 2]);
    expect(statusLabel('existing')).toContain('no se cambia');
    expect(resultMessage({ applied: true, created: 1, skipped: 2, preview: preview() }))
      .toBe('1 tienda creada, 2 omitidas (ya existían o estaban repetidas)');
    expect(resultMessage({ applied: false, created: 0, skipped: 0, preview: preview({ error_rows: 2 }) }))
      .toContain('2 filas tienen errores');
  });
});
