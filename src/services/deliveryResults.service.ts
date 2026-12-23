import { invoke } from '@tauri-apps/api/core';

/** Un resultado de entrega que el PC rechazó al recibir la jornada del celular (H-05). */
export interface DeliveryResultRejection {
  id: number;
  worker_id: string;
  worker_name: string | null;
  export_id: string;
  /** UUID del resultado en el celular, o `#n` si venía sin id válido. */
  result_key: string;
  sale_id: number | null;
  /** `delivered` o `not_delivered`, si el resultado traía uno válido. */
  status: string | null;
  reason: string;
  /** Cuándo el vendedor lo marcó, si traía una fecha legible. */
  result_at: string | null;
  received_at: string;
  resolved_at: string | null;
  resolution_note: string | null;
}

export const listDeliveryResultRejections = (includeResolved = false): Promise<DeliveryResultRejection[]> =>
  invoke('list_delivery_result_rejections', { includeResolved });

export const resolveDeliveryResultRejection = (id: number, note: string): Promise<DeliveryResultRejection> =>
  invoke('resolve_delivery_result_rejection', { id, note });
