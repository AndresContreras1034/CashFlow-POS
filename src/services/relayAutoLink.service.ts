/**
 * Relé automático: si el PC declara `relayAutoLink` y trae `relay.link_code` en la configuración (agenda),
 * el celular canjea ese código solo, con la MISMA función que el formulario manual (`linkFromCode`).
 * - Una sola vez: ya vinculado, o código ya intentado (se recuerda solo un hash corto, nunca el código) = no hace nada.
 * - Sin internet: no se marca como intentado (se reintenta con la próxima configuración) y queda un aviso discreto.
 * - Nunca imprime ni guarda el código en claro; un fallo jamás rompe la aplicación del resto de la configuración.
 */
import type { AgendaRelay } from '../utils/agenda';
import type { PcCapabilities } from '../utils/pcCapabilities';
import { sha256Hex, utf8 } from '../utils/relayCrypto';
import { readStored, writeStored } from '../utils/mobileStorage';
import { notify } from '../utils/notifications';
import { playFeedback } from '../utils/actionFeedback';

export const AUTO_LINK_TRIED_KEY = 'cashflow.mobile.relayAutoLinkTried';
export const AUTO_LINKED_NOTICE = 'Relé conectado automáticamente';
export const AUTO_LINK_RETRY_NOTICE = 'No se pudo conectar el relé automáticamente; se reintentará con la próxima actualización.';
const NETWORK_FAILURE = /sin internet|sin conexión|tardó demasiado|no responde/i;
const MAX_TRIED = 20;

export type AutoLinkOutcome = 'linked' | 'skipped' | 'retry' | 'failed';

let running: Promise<AutoLinkOutcome> | null = null;

const fingerprint = async (code: string): Promise<string> => (await sha256Hex(utf8(code.trim()))).slice(0, 16);

function markTried(print: string): void {
  const tried = readStored<string[]>(AUTO_LINK_TRIED_KEY) ?? [];
  if (!tried.includes(print)) writeStored(AUTO_LINK_TRIED_KEY, [...tried, print].slice(-MAX_TRIED));
}

async function run(relay: AgendaRelay): Promise<AutoLinkOutcome> {
  // Import dinámico: relaySync.service importa mobileApp.service, que usa este módulo.
  const { linkFromCode, relayIsConfigured } = await import('./relaySync.service');
  if (relayIsConfigured()) return 'skipped';
  const print = await fingerprint(relay.linkCode);
  if ((readStored<string[]>(AUTO_LINK_TRIED_KEY) ?? []).includes(print)) return 'skipped';
  try {
    await linkFromCode(relay.linkCode);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '';
    if (NETWORK_FAILURE.test(message)) {
      notify(AUTO_LINK_RETRY_NOTICE, 'warn');
      return 'retry';
    }
    // Código inválido, usado o caducado (o pide confirmar algo): no se insiste y no se alarma.
    markTried(print);
    return 'failed';
  }
  markTried(print);
  notify(AUTO_LINKED_NOTICE, 'ok');
  playFeedback('success');
  return 'linked';
}

/** Punto de entrada: no lanza nunca. Sin capacidad o sin `relay` no hace nada. */
export function autoLinkRelay(relay: AgendaRelay | undefined, capabilities: PcCapabilities | undefined): Promise<AutoLinkOutcome> {
  if (!relay || !capabilities?.relayAutoLink) return Promise.resolve('skipped');
  if (running) return running;
  const current = run(relay).catch((): AutoLinkOutcome => 'failed').finally(() => { if (running === current) running = null; });
  running = current;
  return current;
}
