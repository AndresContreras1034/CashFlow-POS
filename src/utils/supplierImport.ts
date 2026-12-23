import type {
  ImportLinkStatus,
  ImportSupplierStatus,
  SupplierImportPreview,
  SupplierImportResult,
  SupplierImportRow,
} from '../types/suppliers';

export const IMPORT_HEADER = 'proveedor,telefono,producto_codigo';
export const IMPORT_EXAMPLE = [
  IMPORT_HEADER,
  'Dulces del Norte,3001234567,GOM-001',
  'Dulces del Norte,,7701234567890|CHO-002',
  'Distribuidora Sur,3109876543,',
].join('\n');

export const MAX_IMPORT_ROWS = 2000;
export const MAX_IMPORT_BYTES = 1_000_000;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** ¿El texto trae algo que importar? (el servidor valida de nuevo todo). */
export const importTextBlockedReason = (text: string): string | null => {
  const body = text.trim();
  if (body === '') return 'Pega la lista o elige un archivo CSV';
  if (new TextEncoder().encode(body).length > MAX_IMPORT_BYTES) {
    return 'El texto es demasiado grande (máximo 1 MB): divide la lista en partes';
  }
  const lines = body.split(/\r?\n/).filter(line => line.trim() !== '');
  if (lines.length > MAX_IMPORT_ROWS + 1) {
    return `Máximo ${MAX_IMPORT_ROWS} filas por importación: divide la lista en partes`;
  }
  return null;
};

export const supplierStatusLabel = (status: ImportSupplierStatus): string => ({
  new: 'Proveedor nuevo',
  existing: 'Ya existe',
  inactive: 'Desactivado',
  invalid: 'Con error',
}[status]);

export const linkStatusLabel = (status: ImportLinkStatus): string => ({
  none: 'Sin producto',
  new: 'Vínculo nuevo',
  existing: 'Ya vinculado',
  duplicate: 'Repetido en la lista',
  invalid: 'Con error',
}[status]);

/** Resumen de la vista previa: «2 proveedores nuevos · 1 ya existe · 5 vínculos nuevos…». */
export const previewSummary = (preview: SupplierImportPreview): string => {
  const parts = [
    plural(preview.new_suppliers, 'proveedor nuevo', 'proveedores nuevos'),
    plural(preview.existing_suppliers, 'ya existe', 'ya existen'),
    plural(preview.new_links, 'vínculo nuevo', 'vínculos nuevos'),
    plural(preview.existing_links, 'vínculo ya existe u omitido', 'vínculos ya existen u omitidos'),
  ];
  if (preview.error_rows > 0) parts.push(plural(preview.error_rows, 'fila con error', 'filas con error'));
  return parts.join(' · ');
};

/** Texto del resultado visible tras aplicar (o de por qué no se aplicó nada). */
export const resultMessage = (result: SupplierImportResult): string => {
  if (!result.applied) {
    return `No se aplicó nada: ${plural(result.preview.error_rows, 'fila tiene error', 'filas tienen error')}. Corrígelas y vuelve a intentar`;
  }
  return [
    `Proveedores: ${result.suppliers_created} creados, ${result.suppliers_skipped} omitidos (ya existían)`,
    `Vínculos: ${result.links_created} creados, ${result.links_skipped} omitidos (ya existían o repetidos)`,
  ].join(' · ');
};

/** Filas con error primero (ordenadas por línea), luego el resto en su orden. */
export const orderedRows = (rows: readonly SupplierImportRow[]): SupplierImportRow[] => {
  const errors = rows.filter(row => row.error !== null);
  const rest = rows.filter(row => row.error === null);
  return [...errors, ...rest];
};

/** Texto de la fila para el error legible: «Línea 4 · Proveedor: motivo». */
export const rowErrorText = (row: SupplierImportRow): string =>
  `Línea ${row.line}${row.supplier ? ` · ${row.supplier}` : ''}: ${row.error ?? ''}`;

/** Solo se puede aplicar lo que se previsualizó sin errores y con el texto sin cambios. */
export const canApplyImport = (
  preview: SupplierImportPreview | null,
  previewedText: string | null,
  currentText: string,
): boolean =>
  preview !== null && preview.can_apply && previewedText === currentText;
