/**
 * Lo que el celular hace con las partes de `agenda.json` que NO son la agenda: capacidades, decisiones sobre
 * devoluciones (`returnValidations`) y sobre ediciones de ventas (`saleEditDecisions`). Va aparte del servicio
 * (que depende de Tauri) para que la prueba de contrato cruzada (M5) ejecute exactamente este código.
 */
import type { Agenda } from '../utils/agenda';
import { NO_CAPABILITIES } from '../utils/pcCapabilities';
import type { openMobileDb } from './mobileDb';

type MobileDb = Awaited<ReturnType<typeof openMobileDb>>;
export type AgendaApplier = Pick<MobileDb, 'saveCapabilities' | 'applyReturnValidations' | 'applySaleEditDecisions'>;

export interface AgendaApplied {
  /** La agenda sin lo que se aplica aparte (lo que se guarda en la tabla `agenda`). */
  plain: Omit<Agenda, 'returnValidations' | 'saleEditDecisions' | 'capabilities' | 'deliveryResultStates' | 'relay'>;
  /** Lo que el PC cuenta de las entregas que no pudo guardar (H-05); se guarda aparte, no con la agenda. */
  deliveryResultStates: NonNullable<Agenda['deliveryResultStates']>;
  capabilitiesChanged: boolean;
  /** Código de relé automático: viaja aparte, se canjea y nunca se guarda con la agenda. */
  relay?: Agenda['relay'];
  capabilities: Agenda['capabilities'];
  /** Informes de devolución cuyo estado cambió. */
  returnsChanged: number;
  /** Ediciones de ventas cuya decisión cambió. */
  editsChanged: number;
}

export async function applyAgendaDecisions(database: AgendaApplier, agenda: Agenda): Promise<AgendaApplied> {
  const { returnValidations, saleEditDecisions, capabilities, deliveryResultStates, relay, ...plain } = agenda;
  // Lo que el PC dice entender se guarda siempre (aunque la agenda no cambie); sin el campo = PC viejo = todo apagado.
  const capabilitiesChanged = await database.saveCapabilities(capabilities ?? { ...NO_CAPABILITIES }, agenda.updatedAt);
  // Las decisiones viajan en la agenda pero se aplican siempre (aunque la agenda no cambie).
  const returnsChanged = returnValidations && returnValidations.length > 0 ? await database.applyReturnValidations(returnValidations) : 0;
  const editsChanged = saleEditDecisions && saleEditDecisions.length > 0 ? await database.applySaleEditDecisions(saleEditDecisions) : 0;
  return { plain, capabilitiesChanged, relay, capabilities, returnsChanged, editsChanged, deliveryResultStates: deliveryResultStates ?? [] };
}
