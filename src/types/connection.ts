export type ConfigSource = 'environment' | 'wizard' | 'legacy_file' | 'development' | 'none';

export interface StoredConnection {
  host: string;
  port: number;
  database: string;
  username: string;
  /** Base incluida: la app arranca y apaga su propio PostgreSQL. */
  embedded?: boolean;
}

export interface ConnectionStatus {
  ready: boolean;
  source: ConfigSource;
  problem: string | null;
  current: StoredConnection | null;
  has_saved_password: boolean;
  /** Esta instalación trae PostgreSQL: se puede usar la base incluida. */
  embedded_available: boolean;
}

export interface ConnectionForm extends StoredConnection {
  password: string | null;
}

export interface CreateDatabaseForm {
  host: string;
  port: number;
  admin_username: string;
  admin_password: string | null;
  database: string;
  username: string;
}

export interface ConnectionTest {
  server_version: string;
  schema_version: number | null;
  app_schema_version: number;
  can_create: boolean;
}

export interface ActivationResult {
  restarting: boolean;
  warnings: string[];
}

export const SOURCE_LABELS: Record<ConfigSource, string> = {
  environment: 'Variable de entorno DATABASE_URL',
  wizard: 'Asistente de conexión',
  legacy_file: 'Archivo .env (instalación anterior)',
  development: 'Archivo .env de desarrollo',
  none: 'Sin configurar',
};

/** Prefijo del backend cuando la base todavía no está lista. */
export const NOT_READY_PREFIX = 'BD_NO_CONFIGURADA:';

/** Texto corto del resultado de "Probar conexión". */
export function describeTest(test: ConnectionTest): string {
  const server = `PostgreSQL ${test.server_version.split(' ')[0]}`;
  if (test.schema_version === null) {
    return `${server}. La base está vacía: las tablas se crean al conectar.`;
  }
  if (test.schema_version < test.app_schema_version) {
    return `${server}. La base se actualizará de la versión ${test.schema_version} a la ${test.app_schema_version} al conectar.`;
  }
  return `${server}. La base está al día (versión ${test.schema_version}).`;
}
