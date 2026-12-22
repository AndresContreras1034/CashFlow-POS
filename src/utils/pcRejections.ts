/**
 * Rechazos del PC: deja `rechazadas/<vendedor>/<archivo>.json` y al lado
 * `<archivo>.json.motivo.txt`. Aquí se leen solo los de jornadas aún sin confirmar.
 */
import { PART_SUFFIX, safeId, uploadPath, workdaySyncName, type FolderEntry, type SyncFolder } from './driveSync';
import type { WorkdayExport } from '../types/workforce';

export interface PcRejection {
  exportId: string;
  day: string;
  reason: string;
  advice: string;
}

const NOTE_SUFFIX = '.motivo.txt';

/** Qué debe hacer el vendedor, según el texto que escribe el PC (`workday_devices.rs`). */
export function rejectionAdvice(reason: string): string {
  const text = reason.toLocaleLowerCase('es-CO');
  if (text.includes('no corresponde a la clave')) {
    return 'Si reinstalaste la app o borraste sus datos, pide al administrador que revoque el vínculo anterior y vincule este celular, o pega tú mismo un código de vinculación nuevo en Ajustes → Sincronización (no hace falta comparar la huella). Después pulsa «Reenviar».';
  }
  if (text.includes('no está vinculado')) {
    return 'Pega tu código de vinculación en Ajustes → Sincronización (o pide uno nuevo al administrador): ya no hace falta comparar la huella. Después pulsa «Reenviar».';
  }
  if (text.includes('revocad')) {
    return 'El administrador revocó este celular. Pídele un código de vinculación nuevo, pégalo en Ajustes → Sincronización y después pulsa «Reenviar».';
  }
  if (text.includes('sin firma') || text.includes('no trae firma')) {
    return 'El archivo llegó sin firma. Actualiza la app y después pulsa «Reenviar».';
  }
  return 'Muestra este motivo al administrador.';
}

/** El PC agrega `_<8 hex>` cuando ya había un rechazado con ese nombre. */
const isNoteOf = (note: string, fileName: string): boolean => {
  if (!note.endsWith(NOTE_SUFFIX)) return false;
  const rejected = note.slice(0, -NOTE_SUFFIX.length);
  return rejected.replace(/_[0-9a-f]{8}\.json$/, '.json') === fileName || rejected === fileName;
};

export async function readRejections(folder: SyncFolder, workdays: WorkdayExport[]): Promise<PcRejection[]> {
  const found: PcRejection[] = [];
  // Una lista por vendedor (no por jornada), todas a la vez.
  const noteLists = new Map<string, Promise<FolderEntry[]>>();
  for (const workday of workdays) {
    const vendor = safeId(workday.worker.id);
    if (noteLists.has(vendor)) continue;
    const listing = folder.list(['rechazadas', vendor]);
    listing.catch(() => undefined);
    noteLists.set(vendor, listing);
  }
  const uploadLists = new Map<string, Promise<FolderEntry[]>>();
  for (const workday of workdays) {
    const fileName = workdaySyncName(workday);
    const vendor = safeId(workday.worker.id);
    const dir = ['rechazadas', vendor];
    const notes = ((await noteLists.get(vendor)) ?? [])
      .filter(entry => !entry.isDir && !entry.name.endsWith(PART_SUFFIX) && isNoteOf(entry.name, fileName))
      .sort((a, b) => b.lastModified - a.lastModified);
    if (notes.length === 0) continue;
    // Si ya se reenvió y el PC aún no lo revisa, no se repite el aviso viejo.
    if (!uploadLists.has(vendor)) uploadLists.set(vendor, folder.list(uploadPath(workday.worker.id)));
    if ((await uploadLists.get(vendor) ?? []).some(entry => entry.name === fileName)) continue;
    const note = await folder.read(dir, notes[0].name);
    const reason = /^Motivo: (.*)$/m.exec(note)?.[1].trim() || 'sin detalle';
    found.push({
      exportId: workday.export_id,
      day: workday.shift.opened_at.slice(0, 10),
      reason,
      advice: rejectionAdvice(reason),
    });
  }
  return found;
}
