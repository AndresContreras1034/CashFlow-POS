/** Qué transportes participan ahora (Drive, relé o ambos). Un solo lugar para que Drive y relé no se pisen. */
import { loadSyncState } from './driveSync';
import { loadRelayState, relayActive, relayLinked } from './relayState';

/** Drive participa: hay conexión con Drive y el transporte no es «solo relé» (con relé vinculado). */
export const driveOn = (): boolean => {
  if (!loadSyncState().folderUri) return false;
  return !relayLinked() || loadRelayState().transport !== 'relay';
};

/** El relé participa: vinculado y el transporte no es «solo Drive». */
export const relayOn = (): boolean => relayActive();

/** Hay por dónde enviar. Sin ninguno las ventas quedan guardadas en el celular y se avisa que falta vincular. */
export const canSend = (): boolean => driveOn() || relayOn();
