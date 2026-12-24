import type {
  CustomerImportPreview, CustomerImportResult, CustomerImportRow, CustomerImportStatus,
} from '../services/customers.service';

export const CUSTOMER_IMPORT_HEADER = 'nombre,direccion,barrio,municipio,telefono,notas';
export const CUSTOMER_IMPORT_EXAMPLE = [
  CUSTOMER_IMPORT_HEADER,
  'Tienda La Esperanza,Calle 1 # 2-01,Centro,Girardot,3000000001,',
  'Minimercado San José,Carrera 2 # 4-03,Las Palmas,,3000000003,Cierra a las 6',
  'Abarrotes El Vecino,,,,,',
].join('\n');

export const MAX_IMPORT_ROWS = 2000;
export const MAX_IMPORT_BYTES = 1_000_000;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export const importTextBlockedReason = (text: string): string | null => {
  const body = text.trim();
  if (body === '') return 'Pega la lista o elige un archivo CSV';
  if (new TextEncoder().encode(body).length > MAX_IMPORT_BYTES) {
    return 'El texto es demasiado grande (máximo 1 MB): divide la lista en partes';
  }
  if (body.split(/\r?\n/).filter(line => line.trim() !== '').length > MAX_IMPORT_ROWS + 1) {
    return `Máximo ${MAX_IMPORT_ROWS} filas por importación: divide la lista en partes`;
  }
  return null;
};

export const statusLabel = (status: CustomerImportStatus): string => ({
  new: 'Nueva',
  existing: 'Ya existe (no se cambia)',
  duplicate: 'Repetida en el archivo',
  invalid: 'Con error',
}[status]);

export const previewSummary = (preview: CustomerImportPreview): string => {
  const parts = [
    plural(preview.new_customers, 'tienda nueva', 'tiendas nuevas'),
    plural(preview.existing_customers, 'ya existe', 'ya existen'),
  ];
  if (preview.duplicate_rows > 0) parts.push(plural(preview.duplicate_rows, 'repetida en el archivo', 'repetidas en el archivo'));
  if (preview.error_rows > 0) parts.push(plural(preview.error_rows, 'fila con error', 'filas con error'));
  return parts.join(' · ');
};

export const resultMessage = (result: CustomerImportResult): string =>
  result.applied
    ? `${plural(result.created, 'tienda creada', 'tiendas creadas')}, ${plural(result.skipped, 'omitida', 'omitidas')} (ya existían o estaban repetidas)`
    : `No se importó nada: ${plural(result.preview.error_rows, 'fila tiene un error', 'filas tienen errores')}. Corrígelas y vuelve a intentar.`;

/** Primero las filas con error, para que se vean sin desplazarse. */
export const orderedRows = (rows: readonly CustomerImportRow[]): CustomerImportRow[] =>
  [...rows].sort((a, b) => Number(b.error !== null) - Number(a.error !== null) || a.line - b.line);

export const rowErrorText = (row: CustomerImportRow): string => `Línea ${row.line}: ${row.error ?? ''}`;

/** Solo se aplica el mismo texto que se revisó (si se edita, hay que revisar de nuevo). */
export const canApplyImport = (
  preview: CustomerImportPreview | null, previewedText: string | null, text: string,
): boolean => preview !== null && preview.can_apply && previewedText === text;
