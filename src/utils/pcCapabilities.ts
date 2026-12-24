/**
 * Capacidades que declara el PC en `agenda.json.capabilities` (contrato: `docs/CONTRATO-CAPACIDADES.md`).
 * El celular nuevo solo emite lo que el PC dice entender: un PC viejo no publica el campo y
 * eso significa «todo apagado». Es DATO no confiable: JSON roto o tipos raros = apagado.
 */

export interface PcCapabilities {
  /** El PC importa `creditSales` (fiado y pago mixto). */
  fiados: boolean;
  /** El PC importa `saleEdits` (ediciones de ventas ya enviadas) y devuelve `saleEditDecisions`. */
  saleEdits: boolean;
  /** El PC lee `saleLocalId/saleInvoice/saleCreatedAt/saleTotal` de los informes de devolución. */
  returnAttribution: boolean;
  /** El PC acepta informes con motivo `regret` (arrepentimiento). */
  regret: boolean;
  /**
   * El PC entiende `quantity_milli` en las líneas de venta (venta fraccionada, U-05). F-5: solo se LEE y se guarda;
   * ninguna función de venta la usa todavía (F-10) y no entra en `CAPABILITY_NAMES` (no cambia el resumen de sync).
   */
  fractionalSales: boolean;
  /**
   * El PC puede publicar `relay: { url, link_code }` en la agenda y el celular canjea ese código solo (relé automático).
   * Como `fractionalSales`: no entra en `CAPABILITY_NAMES`. Ausente = apagada = comportamiento de siempre.
   */
  relayAutoLink: boolean;
  /**
   * QOE-10: el PC publica el detalle de cada entrega (renglones, teléfono, dirección, coordenadas) y sabe guardar la
   * entrega parcial (`partial` + `items`). Como `relayAutoLink`: no entra en `CAPABILITY_NAMES`. Ausente = apagada =
   * comportamiento de siempre (ni se muestra detalle ni se emite `partial`).
   */
  deliveryDetail: boolean;
  /**
   * ROL-04: el PC publica `dayRoles` (qué hace la persona cada día: vendedor, entregador o ambos). Como `deliveryDetail`:
   * no entra en `CAPABILITY_NAMES`. Ausente = apagada = el rol de siempre (`role`) todos los días.
   */
  rolePerDay: boolean;
}

export type CapabilityName = keyof PcCapabilities;
export const CAPABILITY_NAMES: readonly CapabilityName[] = ['fiados', 'saleEdits', 'returnAttribution', 'regret'];

/** PC viejo (o sin noticias): todo apagado. */
export const NO_CAPABILITIES: Readonly<PcCapabilities> = Object.freeze({
  fiados: false, saleEdits: false, returnAttribution: false, regret: false, fractionalSales: false, relayAutoLink: false, deliveryDetail: false, rolePerDay: false,
});

/** Todo lo que el PC de hoy declara encendido (`fractionalSales` queda apagada hasta F-13; las pruebas de F-10 la encienden aparte). */
export const ALL_CAPABILITIES: Readonly<PcCapabilities> = Object.freeze({
  fiados: true, saleEdits: true, returnAttribution: true, regret: true, fractionalSales: false, relayAutoLink: false, deliveryDetail: false, rolePerDay: false,
});

/** Solo el número 1 (o `true`) enciende una capacidad; cualquier otra cosa la deja apagada. */
const isOn = (value: unknown): boolean => value === 1 || value === true;

/** Lee el campo `capabilities` del PC. Nunca lanza: lo ausente, roto o de otro tipo queda apagado. */
export function parseCapabilities(raw: unknown): PcCapabilities {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ...NO_CAPABILITIES };
  const record = raw as Record<string, unknown>;
  // Solo claves propias: nada heredado del prototipo enciende una capacidad.
  const flag = (name: CapabilityName) => Object.prototype.hasOwnProperty.call(record, name) && isOn(record[name]);
  return { fiados: flag('fiados'), saleEdits: flag('saleEdits'), returnAttribution: flag('returnAttribution'), regret: flag('regret'),
    fractionalSales: flag('fractionalSales'), relayAutoLink: flag('relayAutoLink'), deliveryDetail: flag('deliveryDetail'), rolePerDay: flag('rolePerDay') };
}

/** Lo guardado en el celular: las capacidades y la `updatedAt` de la agenda que las trajo. */
export interface StoredCapabilities { capabilities: PcCapabilities; at: string }

/** Lee lo guardado (texto JSON de la tabla `meta`); lo dañado equivale a «todo apagado». */
export function parseStoredCapabilities(text: string | null | undefined): StoredCapabilities {
  if (!text) return { capabilities: { ...NO_CAPABILITIES }, at: '' };
  try {
    const raw = JSON.parse(text) as { capabilities?: unknown; at?: unknown };
    return {
      capabilities: parseCapabilities(raw?.capabilities),
      at: typeof raw?.at === 'string' ? raw.at : '',
    };
  } catch {
    return { capabilities: { ...NO_CAPABILITIES }, at: '' };
  }
}

export const NO_FIADO_NOTICE = 'El PC aún no admite fiado: actualiza el PC.';
export const NO_EDIT_SENT_NOTICE = 'El PC aún no admite ediciones de ventas ya enviadas: actualiza el PC.';
export const NO_REGRET_NOTICE = 'El PC aún no admite el motivo «Arrepentimiento»: actualiza el PC.';
