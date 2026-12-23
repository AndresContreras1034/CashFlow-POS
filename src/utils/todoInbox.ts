/**
 * Bandeja «Por hacer» (ADM-05): reúne lo que espera una acción del administrador.
 * Solo lógica pura: de dónde salen los números está en `services/todoInbox.service.ts`.
 */

export type TodoKey =
  | 'saleEdits'
  | 'pendingSales'
  | 'deliveryResults'
  | 'returnReports'
  | 'rejectedReturnReports'
  | 'overdueFiados'
  | 'rejectedFiados'
  | 'workdaysToImport'
  | 'workdaysRejected'
  | 'shortages';

/** Cantidad de cada cosa pendiente; `null` = no se pudo consultar (no es lo mismo que cero). */
export type TodoCounts = Record<TodoKey, number | null>;

/** Un tope de lista (p. ej. 2.000 fiados) hace que el número sea «al menos». */
export type TodoTruncated = Partial<Record<TodoKey, boolean>>;

export const EMPTY_TODO_COUNTS: TodoCounts = {
  saleEdits: null, pendingSales: null, deliveryResults: null, returnReports: null,
  rejectedReturnReports: null, overdueFiados: null, rejectedFiados: null,
  workdaysToImport: null, workdaysRejected: null, shortages: null,
};

export type TodoModule = '/workers' | '/returns' | '/cuentas' | '/inventory';

export interface TodoDefinition {
  key: TodoKey;
  title: string;
  /** Qué significa y qué hacer, en palabras de un dueño de negocio. */
  hint: string;
  /** Pantalla donde se resuelve. */
  to: string;
  /** Entrada del menú a la que suma su insignia. */
  module: TodoModule;
  /** Dinero o datos en juego: se muestra primero. */
  urgent: boolean;
}

/** Secciones de «Trabajadores» a las que se puede llegar desde fuera (`?seccion=`). */
export const WORKERS_SECTIONS = ['sync', 'pending', 'saleEdits', 'team', 'stores', 'consolidated', 'weekly', 'payroll'] as const;
export type WorkersSectionKey = (typeof WORKERS_SECTIONS)[number];

export const workersSectionFromSearch = (search: string): WorkersSectionKey | null => {
  const value = new URLSearchParams(search).get('seccion');
  return (WORKERS_SECTIONS as readonly string[]).includes(value ?? '') ? (value as WorkersSectionKey) : null;
};

export const TODO_DEFINITIONS: readonly TodoDefinition[] = [
  { key: 'saleEdits', title: 'Ediciones de ventas por decidir',
    hint: 'Un vendedor cambió una venta ya enviada y no se pudo aplicar sola. Revisa el antes y el después y aplícala o recházala.',
    to: '/workers?seccion=saleEdits', module: '/workers', urgent: true },
  { key: 'pendingSales', title: 'Ventas por resolver',
    hint: 'Ventas de una jornada que no se guardaron (por ejemplo, un producto que no existe). Corrige el motivo y reintenta, o descártala.',
    to: '/workers?seccion=pending', module: '/workers', urgent: true },
  { key: 'deliveryResults', title: 'Resultados de entrega por resolver',
    hint: 'Entregas que el celular marcó y el computador no pudo guardar. El entregador ya las ve como enviadas.',
    to: '/workers?seccion=pending', module: '/workers', urgent: false },
  { key: 'returnReports', title: 'Informes de devolución por validar',
    hint: 'Devoluciones o arrepentimientos que declaró un vendedor. El inventario solo cambia cuando tú los validas.',
    to: '/returns', module: '/returns', urgent: true },
  { key: 'rejectedReturnReports', title: 'Informes de devolución rechazados al importar',
    hint: 'No pasaron la revisión del computador. Pide al vendedor que los levante de nuevo.',
    to: '/returns', module: '/returns', urgent: false },
  { key: 'overdueFiados', title: 'Fiados vencidos',
    hint: 'Clientes que ya pasaron la fecha de pago. Registra el abono o llama a cobrar.',
    to: '/cuentas/cobrar', module: '/cuentas', urgent: true },
  { key: 'rejectedFiados', title: 'Fiados o abonos rechazados al importar',
    hint: 'Llegaron del celular pero no se guardaron. Revísalos en «Por cobrar» antes de dar la cuenta por buena.',
    to: '/cuentas/cobrar', module: '/cuentas', urgent: true },
  { key: 'workdaysToImport', title: 'Jornadas por importar',
    hint: 'Archivos de jornada que ya llegaron y todavía no se guardan en el computador.',
    to: '/workers?seccion=sync', module: '/workers', urgent: false },
  { key: 'workdaysRejected', title: 'Jornadas rechazadas o con error',
    hint: 'Archivos que el computador no aceptó (firma, formato o celular desconocido). Pide al vendedor que los vuelva a enviar.',
    to: '/workers?seccion=sync', module: '/workers', urgent: true },
  { key: 'shortages', title: 'Productos faltantes',
    hint: 'Productos con stock en negativo porque se vendió más de lo registrado. Revisa y repón.',
    to: '/inventory', module: '/inventory', urgent: false },
];

export interface TodoRow extends TodoDefinition {
  count: number | null;
  /** El número es «al menos» (la lista se cortó en su tope). */
  atLeast: boolean;
}

/** Filas con algo pendiente o que no se pudo consultar; las urgentes primero y, dentro, las más numerosas. */
export function buildTodoRows(counts: TodoCounts, truncated: TodoTruncated = {}): TodoRow[] {
  return TODO_DEFINITIONS
    .map(def => ({ ...def, count: counts[def.key], atLeast: truncated[def.key] === true }))
    .filter(row => row.count === null || row.count > 0)
    .map((row, index) => ({ row, index }))
    .sort((a, b) =>
      Number(b.row.urgent) - Number(a.row.urgent)
      || (b.row.count ?? 0) - (a.row.count ?? 0)
      || a.index - b.index)
    .map(item => item.row);
}

/** Total pendiente (lo no consultado no suma). */
export const totalTodo = (counts: TodoCounts): number =>
  TODO_DEFINITIONS.reduce((sum, def) => sum + (counts[def.key] ?? 0), 0);

/** Pendientes de un módulo del menú. */
export const todoByModule = (counts: TodoCounts): Record<TodoModule, number> => {
  const result: Record<TodoModule, number> = { '/workers': 0, '/returns': 0, '/cuentas': 0, '/inventory': 0 };
  for (const def of TODO_DEFINITIONS) result[def.module] += counts[def.key] ?? 0;
  return result;
};

/** Número de la insignia del menú para una ruta (`0` = sin insignia). La entrada «Por hacer» muestra el total. */
export const badgeForPath = (path: string, counts: TodoCounts): number =>
  path === TODO_PATH ? totalTodo(counts) : (todoByModule(counts) as Record<string, number | undefined>)[path] ?? 0;

export const TODO_PATH = '/por-hacer';

/** «99+» para que la insignia no desborde el menú. */
export const badgeText = (value: number): string => (value > 99 ? '99+' : String(value));

export const countText = (row: Pick<TodoRow, 'count' | 'atLeast'>): string =>
  row.count === null ? 'No se pudo consultar' : `${row.count.toLocaleString('es-CO')}${row.atLeast ? ' o más' : ''}`;
