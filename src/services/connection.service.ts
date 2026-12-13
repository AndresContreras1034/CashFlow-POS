import { invoke } from './tauri';
import type {
  ActivationResult,
  ConnectionForm,
  ConnectionStatus,
  ConnectionTest,
  CreateDatabaseForm,
} from '../types/connection';

export const getConnectionStatus = () => invoke<ConnectionStatus>('db_connection_status');

export const testConnection = (form: ConnectionForm) =>
  invoke<ConnectionTest>('db_test_connection', { form });

export const saveConnection = (form: ConnectionForm) =>
  invoke<ActivationResult>('db_save_connection', { form });

export const createDatabase = (form: CreateDatabaseForm) =>
  invoke<ActivationResult>('db_create_database', { form });

/** Base incluida: crea el PostgreSQL propio de la app, la base y conecta. */
export const setupEmbeddedDatabase = () => invoke<ActivationResult>('db_setup_embedded');

/** Devuelve la ruta del .zip generado. */
export const exportDiagnostics = (destination: string) =>
  invoke<string>('export_diagnostics', { destination });
