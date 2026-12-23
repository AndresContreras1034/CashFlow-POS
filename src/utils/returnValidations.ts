/**
 * Decisiones del PC sobre las devoluciones declaradas (`returnValidations` del `agenda.json`).
 * Son DATO no confiable: se valida cada campo y lo dañado se omite sin tumbar la agenda.
 */
import type { ReturnSaleLink, ReturnValidationStatus } from '../types/workforce';

export interface ReturnValidation {
  reportId: string;
  status: ReturnValidationStatus;
  acceptedQty: number;
  note?: string;
  at: string;
  link?: ReturnSaleLink;
  /** Venta (número local de ESTE celular) a la que el PC atribuyó el informe; solo con `link = 'linked'`. */
  saleLocalId?: number;
  /** El PC ya devolvió el dinero de este informe. */
  moneyReturned?: true;
  /** `import`: no lo decidió el administrador; el PC rechazó el informe al recibir la jornada y NO lo guardó (H-10). */
  origin?: 'import';
}

const STATUSES: readonly ReturnValidationStatus[] = ['accepted', 'rejected', 'adjusted'];
const LINKS: readonly ReturnSaleLink[] = ['none', 'pending', 'linked', 'mismatch'];
export const MAX_RETURN_VALIDATIONS = 200;

export function parseReturnValidations(raw: unknown): ReturnValidation[] {
  if (!Array.isArray(raw)) return [];
  const result: ReturnValidation[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, MAX_RETURN_VALIDATIONS)) {
    if (typeof item !== 'object' || item === null) continue;
    const row = item as Record<string, unknown>;
    const status = STATUSES.find(value => value === row.status);
    if (typeof row.reportId !== 'string' || !row.reportId || row.reportId.length > 64 || !status) continue;
    if (typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at))) continue;
    if (!Number.isSafeInteger(row.acceptedQty) || (row.acceptedQty as number) < 0) continue;
    if (seen.has(row.reportId)) continue;
    seen.add(row.reportId);
    const link = LINKS.find(value => value === row.link);
    const saleLocalId = Number.isSafeInteger(row.saleLocalId) && (row.saleLocalId as number) >= 1
      ? (row.saleLocalId as number) : undefined;
    const origin = row.origin === 'import' ? 'import' as const : undefined;
    const note = typeof row.note === 'string' ? row.note.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    result.push({
      reportId: row.reportId, status, acceptedQty: row.acceptedQty as number, at: row.at,
      ...(note ? { note } : {}), ...(link ? { link } : {}),
      ...(saleLocalId !== undefined ? { saleLocalId } : {}),
      ...(row.moneyReturned === true ? { moneyReturned: true as const } : {}),
      ...(origin && status === 'rejected' ? { origin } : {}),
    });
  }
  return result;
}
