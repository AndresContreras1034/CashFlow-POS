import { describe, expect, it } from 'vitest';
import {
  backupProblems, badgeForPath, badgeText, buildTodoRows, countText, EMPTY_TODO_COUNTS, todoByModule, totalTodo,
  TODO_DEFINITIONS, workersSectionFromSearch, type TodoCounts,
} from './todoInbox';
import { NAVIGATION_SHORTCUTS } from './shortcuts';

const counts = (over: Partial<TodoCounts>): TodoCounts => ({
  ...Object.fromEntries(Object.keys(EMPTY_TODO_COUNTS).map(key => [key, 0])) as TodoCounts,
  ...over,
});

describe('bandeja «Por hacer»: filas', () => {
  it('sin pendientes no hay filas', () => {
    expect(buildTodoRows(counts({}))).toEqual([]);
    expect(totalTodo(counts({}))).toBe(0);
  });

  it('solo aparecen las cosas con algo pendiente, las urgentes primero y las más numerosas antes', () => {
    const rows = buildTodoRows(counts({ shortages: 9, saleEdits: 2, returnReports: 5, deliveryResults: 3 }));
    expect(rows[0].key).toBe('returnReports');
    expect(rows[1].key).toBe('saleEdits');
    // «Productos faltantes» ya no aparece en la bandeja (a pedido del dueño); los no urgentes quedan al final.
    expect(rows.slice(2).map(row => row.key)).toEqual(['deliveryResults']);
    expect(rows.some(row => row.key === 'shortages')).toBe(false);
  });

  it('lo que no se pudo consultar se muestra (no se confunde con cero) y no suma', () => {
    const data = counts({ saleEdits: null, pendingSales: 4 });
    const rows = buildTodoRows(data);
    expect(rows.map(row => row.key)).toContain('saleEdits');
    expect(countText(rows.find(row => row.key === 'saleEdits')!)).toBe('No se pudo consultar');
    expect(totalTodo(data)).toBe(4);
  });

  it('un tope de lista se dice «o más»', () => {
    const rows = buildTodoRows(counts({ overdueFiados: 2000 }), { overdueFiados: true });
    expect(countText(rows[0])).toContain('o más');
  });

  it('cada fila lleva a una pantalla y a una entrada de menú que existen', () => {
    const paths = NAVIGATION_SHORTCUTS.map(item => item.path as string);
    for (const def of TODO_DEFINITIONS) {
      expect(def.to.startsWith('/')).toBe(true);
      expect(paths).toContain(def.module);
      expect(def.to.split('?')[0].startsWith(def.module)).toBe(true);
    }
  });
});

describe('bandeja «Por hacer»: insignias del menú', () => {
  const data = counts({ saleEdits: 2, pendingSales: 3, returnReports: 4, overdueFiados: 7, shortages: 1, workdaysRejected: 1 });
  it('suma por módulo', () => {
    expect(todoByModule(data)).toEqual({ '/workers': 6, '/returns': 4, '/cuentas': 7, '/inventory': 0, '/settings': 0 });
  });
  it('«Por hacer» muestra el total y las demás su módulo', () => {
    expect(badgeForPath('/por-hacer', data)).toBe(17);
    expect(badgeForPath('/workers', data)).toBe(6);
    expect(badgeForPath('/cuentas', data)).toBe(7);
    expect(badgeForPath('/settings', data)).toBe(0);
    expect(badgeForPath('/audit', data)).toBe(0);
  });
  it('la insignia no desborda', () => {
    expect(badgeText(7)).toBe('7');
    expect(badgeText(100)).toBe('99+');
  });
});

describe('enlace a una sección de Trabajadores', () => {
  it('lee ?seccion= solo si es una sección conocida', () => {
    expect(workersSectionFromSearch('?seccion=saleEdits')).toBe('saleEdits');
    expect(workersSectionFromSearch('?seccion=pending')).toBe('pending');
    expect(workersSectionFromSearch('?seccion=otra')).toBeNull();
    expect(workersSectionFromSearch('')).toBeNull();
  });
  it('todas las filas de Trabajadores apuntan a una sección válida', () => {
    for (const def of TODO_DEFINITIONS.filter(item => item.module === '/workers')) {
      expect(workersSectionFromSearch(def.to.slice(def.to.indexOf('?')))).not.toBeNull();
    }
  });
});

describe('backupProblems', () => {
  const now = new Date('2026-12-24T12:00:00Z');
  const ok = {
    auto_enabled: true, encrypt_enabled: true, encryption_password_set: true, last_success_at: '2026-12-24T06:00:00Z', days_since_success: 0,
    warn_after_days: 2, last_attempt_failed: false, last_error: null, last_restore_check_at: '2026-12-20T06:00:00Z', last_restore_check_ok: true, last_restore_check_error: null,
  };
  it('todo bien: sin avisos', () => expect(backupProblems(ok, now)).toEqual([]));
  it('sin ningún backup', () => expect(backupProblems({ ...ok, last_success_at: null, days_since_success: null, last_restore_check_at: null, last_restore_check_ok: null }, now)).toEqual(['Todavía no hay ningún backup de tus datos.']));
  it('avisa desde el umbral que fijó el dueño, no antes', () => {
    expect(backupProblems({ ...ok, days_since_success: 1 }, now)).toEqual([]);
    expect(backupProblems({ ...ok, days_since_success: 2 }, now)).toEqual(['Llevas 2 días sin un backup bueno.']);
  });
  it('intento fallido y prueba de restauración fallida, cada uno con su motivo', () => {
    const list = backupProblems({ ...ok, last_attempt_failed: true, last_error: 'disco lleno', last_restore_check_ok: false, last_restore_check_error: 'archivo cortado' }, now);
    expect(list).toHaveLength(2);
    expect(list[0]).toContain('disco lleno');
    expect(list[1]).toContain('archivo cortado');
  });
  it('prueba de restauración abandonada o nunca hecha', () => {
    expect(backupProblems({ ...ok, last_restore_check_at: '2026-10-01T06:00:00Z' }, now)[0]).toContain('Hace 84 días');
    expect(backupProblems({ ...ok, last_restore_check_at: null, last_restore_check_ok: null }, now)[0]).toContain('Nunca se ha probado');
  });
  it('cifrado incompleto con el backup automático activo', () => {
    expect(backupProblems({ ...ok, encrypt_enabled: false }, now)[0]).toContain('sin cifrado');
    expect(backupProblems({ ...ok, encryption_password_set: false }, now)[0]).toContain('contraseña');
    expect(backupProblems({ ...ok, auto_enabled: false, encrypt_enabled: false }, now)).toEqual([]);
  });
  it('la fila de respaldo suma a la insignia de Ajustes', () => {
    const counts = { ...EMPTY_TODO_COUNTS, backups: 2 };
    expect(badgeForPath('/settings', counts)).toBe(2);
  });
});
