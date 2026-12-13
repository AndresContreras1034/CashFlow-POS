import { invoke } from './tauri';

export interface MonitoringStatus {
  /** Este instalador trae la dirección del receptor (docs/MONITOREO.md). */
  configured: boolean;
  enabled: boolean;
  last_attempt_at: string | null;
  last_error: string | null;
}

export const getMonitoringStatus = () => invoke<MonitoringStatus>('get_monitoring_status');

export const setMonitoringEnabled = (enabled: boolean) =>
  invoke<void>('set_monitoring_enabled', { enabled });

/** El informe exacto que se envía, para mostrárselo al dueño. */
export const previewMonitoringReport = () => invoke<unknown>('preview_monitoring_report');

/** false: no está configurado o está apagado. */
export const sendMonitoringReport = () => invoke<boolean>('send_monitoring_report');
