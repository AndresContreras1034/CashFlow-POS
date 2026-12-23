import { invoke } from '@tauri-apps/api/core';
import type {
  Presentation, PresentationInput, PresentationPreview, PresentationSummary, PriceChange,
} from '../utils/presentations';

export const listPresentations = (variantId: number): Promise<Presentation[]> =>
  invoke('list_presentations', { variantId });

/** Una sola consulta para muchas variantes (tabla/tarjetas); lista vacía = sin consulta. */
export const listPresentationsForVariants = (variantIds: number[]): Promise<PresentationSummary[]> =>
  variantIds.length === 0 ? Promise.resolve([]) : invoke('list_presentations_for_variants', { variantIds });

export const previewPresentation = (input: PresentationInput): Promise<PresentationPreview> =>
  invoke('preview_presentation', { input });

export const savePresentation = (input: PresentationInput): Promise<Presentation> =>
  invoke('save_presentation', { input });

export const setPresentationActive = (
  id: number, active: boolean, performedBy?: string | null,
): Promise<Presentation> =>
  invoke('set_presentation_active', { id, active, performedBy: performedBy ?? null });

/** `apply = false` solo muestra qué cambiaría. */
export const recalculatePresentations = (
  variantId: number, apply: boolean, performedBy?: string | null,
): Promise<PriceChange[]> =>
  invoke('recalculate_presentations', { variantId, apply, performedBy: performedBy ?? null });
