import { describe, expect, it } from 'vitest';
import {
  badgeForPath, badgeText, buildTodoRows, countText, EMPTY_TODO_COUNTS, todoByModule, totalTodo,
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
    expect(todoByModule(data)).toEqual({ '/workers': 6, '/returns': 4, '/cuentas': 7, '/inventory': 0 });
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
