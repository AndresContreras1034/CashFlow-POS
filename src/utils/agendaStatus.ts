import { readStored, removeStored, writeStored } from './mobileStorage';

const KEY = 'cashflow.agenda.status';
const QUALITY_KEY = 'cashflow.agenda.quality';

/** Último problema al leer `agenda.json` del PC (null si la última lectura salió bien). */
export const loadAgendaStatus = (): { error: string; at: string } | null => readStored<{ error: string; at: string }>(KEY);

export function saveAgendaStatus(error: string | null): void {
  if (error) writeStored(KEY, { error, at: new Date().toISOString() });
  else removeStored(KEY);
}

/** Lo que se descartó al leer la última agenda buena (H-21): entradas dañadas y entradas que sobraron del máximo. */
export interface AgendaQuality { skipped: number; trimmed: number }

export const loadAgendaQuality = (): AgendaQuality | null => {
  const stored = readStored<Partial<AgendaQuality>>(QUALITY_KEY);
  const skipped = Number.isSafeInteger(stored?.skipped) ? stored!.skipped! : 0;
  const trimmed = Number.isSafeInteger(stored?.trimmed) ? stored!.trimmed! : 0;
  return skipped > 0 || trimmed > 0 ? { skipped, trimmed } : null;
};

export function saveAgendaQuality(quality: AgendaQuality): void {
  if (quality.skipped > 0 || quality.trimmed > 0) writeStored(QUALITY_KEY, quality);
  else removeStored(QUALITY_KEY);
}

/** «3 entradas de agenda dañadas omitidas» / «2 entradas sobrantes…»; null si no hubo nada que avisar. */
export function agendaQualityText(quality: AgendaQuality | null): string | null {
  if (!quality) return null;
  const parts: string[] = [];
  if (quality.skipped > 0) {
    parts.push(`${quality.skipped} ${quality.skipped === 1 ? 'entrada de agenda dañada omitida' : 'entradas de agenda dañadas omitidas'}`);
  }
  if (quality.trimmed > 0) {
    parts.push(`${quality.trimmed} ${quality.trimmed === 1 ? 'entrada sobrante no se muestra' : 'entradas sobrantes no se muestran'} (la agenda trae demasiadas por día)`);
  }
  return `${parts.join(' · ')}. Avisa al administrador.`;
}
