import { isSignedWorkdayFile, type SignedWorkdayFile } from '../services/workdayImport.service';
import type { ImportFile } from './workday';

export interface UnwrappedFiles {
  /** Archivos listos para la vista previa: los firmados ya vienen abiertos. */
  files: ImportFile[];
  /** Archivo firmado original por `export_id`, para enviarlo tal cual al PC. */
  signedByExportId: Map<string, SignedWorkdayFile>;
}

/**
 * Abre los archivos firmados para poder mostrarlos. La firma NO se verifica
 * aquí: la verifica el backend, que es quien decide si se aceptan.
 */
export function unwrapSignedFiles(files: ImportFile[]): UnwrappedFiles {
  const signedByExportId = new Map<string, SignedWorkdayFile>();
  const unwrapped = files.map((file): ImportFile => {
    if (!isSignedWorkdayFile(file.raw)) return file;
    try {
      const inner = JSON.parse(file.raw.payload) as unknown;
      const exportId = (inner as { export_id?: unknown } | null)?.export_id;
      if (typeof exportId === 'string') signedByExportId.set(exportId, file.raw);
      return { fileName: file.fileName, raw: inner };
    } catch (cause) {
      return {
        fileName: file.fileName,
        raw: undefined,
        parseError: `El contenido firmado no es JSON válido: ${cause instanceof Error ? cause.message : String(cause)}`,
      };
    }
  });
  return { files: unwrapped, signedByExportId };
}

export const PRICE_REFERENCE_LABEL: Record<string, string> = {
  snapshot: 'el inventario enviado al celular',
  current_catalog: 'el precio actual del catálogo',
  unknown_snapshot: 'el precio actual (el inventario enviado no se encontró)',
};
