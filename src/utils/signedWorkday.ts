import { invoke } from '@tauri-apps/api/core';
import type { WorkdayExport } from '../types/workforce';

/** Archivo de jornada firmado (`docs/FIRMA-JORNADAS.md`, rama del PC). */
export interface SignedWorkdayFile {
  format: 'cashflow-signed-workday';
  format_version: 1;
  algorithm: 'ed25519';
  public_key: string;
  signature: string;
  /** El `WorkdayExport` como texto: la firma cubre estos bytes exactos. */
  payload: string;
}

const sign = (workday: WorkdayExport) =>
  invoke<SignedWorkdayFile>('sign_workday', { workdayJson: JSON.stringify(workday) });

/**
 * Firma cada jornada con la clave del celular. Si la firma falla no se guarda
 * un archivo sin firmar: las jornadas siguen en el celular y se puede repetir.
 */
export async function signWorkdays(
  workdays: WorkdayExport[],
): Promise<SignedWorkdayFile | { workdays: SignedWorkdayFile[] }> {
  const signed = await Promise.all(workdays.map(sign));
  return signed.length === 1 ? signed[0] : { workdays: signed };
}

/** Huella que se compara en el PC al vincular este celular. */
export const workdayKeyFingerprint = (): Promise<string> => invoke('workday_key_fingerprint');
