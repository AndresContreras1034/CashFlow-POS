import { invoke } from '@tauri-apps/api/core';
import type {
  Presentation, PresentationInput, PresentationPreview, PriceChange,
} from '../utils/presentations';

export const listPresentations = (variantId: number): Promise<Presentation[]> =>
  invoke('list_presentations', { variantId });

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
