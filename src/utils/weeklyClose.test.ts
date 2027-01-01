import { describe, expect, it } from 'vitest';
import { FIXTURE_TODAY, MOCK_WORKER_PROFILES, SEED_HISTORY } from './testing/workdayFixtures';
import { workdayDate } from './workdaySync';
import {
  bogotaToday, buildWeeklyClose, describeChange, mondayOf, shiftWeek, weekDates, weekLabel, weeklyCsv, weeklyCsvReport,
  type BoardWorkday, type WeekInput,
} from './weeklyClose';

const board = (items = SEED_HISTORY): BoardWorkday[] => items.map(payload => ({ payload, complete: true }));
const input = (overrides: Partial<WeekInput> = {}): WeekInput => ({
  workers: MOCK_WORKER_PROFILES, workdays: board(), absences: [], today: FIXTURE_TODAY, weekStart: '2026-11-30', ...overrides,
});
const completedTotal = (week: string[], workerId?: string) => SEED_HISTORY
  .filter(item => week.includes(workdayDate(item)) && (!workerId || item.worker.id === workerId))
  .flatMap(item => item.sales).filter(sale => sale.status === 'completed')
  .reduce((sum, sale) => sum + sale.total, 0);

describe('semana lunes–domingo', () => {
  it('encuentra el lunes de cualquier día, domingo incluido', () => {
    expect(mondayOf('2026-12-07')).toBe('2026-12-07');
    expect(mondayOf('2026-12-09')).toBe('2026-12-07');
    expect(mondayOf('2026-12-13')).toBe('2026-12-07');
    expect(mondayOf('2026-12-14')).toBe('2026-12-14');
    expect(mondayOf('2026-01-01')).toBe('2025-12-29');
  });

  it('cambia de semana cruzando mes y año', () => {
    expect(shiftWeek('2026-12-28', 1)).toBe('2027-01-04');
    expect(shiftWeek('2026-12-07', -2)).toBe('2026-11-23');
    expect(weekDates('2026-12-28')).toEqual([
      '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03',
    ]);
    expect(weekLabel('2026-12-28')).toBe('28/12/2026 al 03/01/2027');
  });

  it('usa el huso de Bogotá: el domingo de noche aún es domingo', () => {
    // 03:00 UTC del lunes 14 son las 22:00 del domingo 13 en Bogotá.
    expect(bogotaToday(new Date('2026-12-14T03:00:00Z'))).toBe('2026-12-13');
    expect(mondayOf(bogotaToday(new Date('2026-12-14T03:00:00Z')))).toBe('2026-12-07');
    expect(bogotaToday(new Date('2026-12-14T05:00:00Z'))).toBe('2026-12-14');
  });
});

describe('cierre semanal', () => {
  it('el total de la semana es la suma de lo importado, por día y por vendedor', () => {
    const close = buildWeeklyClose(input());
    const week = weekDates('2026-11-30');
    expect(close.current.days.reduce((sum, day) => sum + day.total, 0)).toBe(close.current.totals.total);
    expect(close.current.totals.total).toBe(completedTotal(week));
    expect(close.current.totals.total).toBeGreaterThan(0);
    for (const item of close.current.workers) {
      expect(item.total).toBe(completedTotal(week, item.worker.id));
    }
    expect(close.current.workers.reduce((sum, item) => sum + item.total, 0)).toBe(close.current.totals.total);
  });

  it('un solo vendedor solo suma lo suyo', () => {
    const close = buildWeeklyClose(input({ workers: [MOCK_WORKER_PROFILES[0]] }));
    expect(close.current.totals.total).toBe(completedTotal(weekDates('2026-11-30'), 'w1'));
  });

  it('avisa los días por importar y deja la cifra como parcial', () => {
    const close = buildWeeklyClose(input({ weekStart: '2026-12-07', today: '2026-12-08' }));
    expect(close.current.days[0].missing).toEqual(['Laura Méndez']);
    expect(close.current.partial).toBe(true);
    expect(close.current.inProgress).toBe(true);
    expect(close.notices.join(' ')).toMatch(/Faltan 1 jornada por importar \(07\/12: Laura Méndez\)/);
    // Hoy y los días por venir no se reclaman.
    expect(close.current.days[1].missing).toEqual([]);
    expect(close.current.days[1].isToday).toBe(true);
    expect(close.current.days[2].isFuture).toBe(true);
  });

  it('una ausencia marcada no es una jornada faltante', () => {
    const close = buildWeeklyClose(input({ weekStart: '2026-12-07', today: '2026-12-08', absences: ['w2|2026-12-07'] }));
    expect(close.current.days[0].missing).toEqual([]);
    expect(close.current.days[0].absences).toBe(1);
    expect(close.current.totals.absences).toBe(1);
    expect(close.current.partial).toBe(false);
  });

  it('una jornada con ventas por resolver cuenta como pendiente y no como faltante', () => {
    const items = board().map(item => workdayDate(item.payload) === '2026-12-07' && item.payload.worker.id === 'w1'
      ? { ...item, complete: false } : item);
    const close = buildWeeklyClose(input({ weekStart: '2026-12-07', today: '2026-12-08', workdays: items }));
    expect(close.current.days[0].pending).toBe(1);
    expect(close.current.totals.pending).toBe(1);
    expect(close.notices.join(' ')).toMatch(/1 jornada tiene ventas por resolver/);
  });

  it('un turno repetido en el panel no se cuenta dos veces', () => {
    const doubled = [...board(), ...board()];
    expect(buildWeeklyClose(input({ workdays: doubled })).current.totals)
      .toEqual(buildWeeklyClose(input()).current.totals);
  });

  it('las ventas anuladas no suman', () => {
    const items = board().map(item => ({
      ...item, payload: { ...item.payload, sales: item.payload.sales.map(sale => ({ ...sale, status: 'cancelled' as const })) },
    }));
    expect(buildWeeklyClose(input({ workdays: items })).current.totals.total).toBe(0);
  });

  it('compara con la semana anterior', () => {
    const close = buildWeeklyClose(input({ weekStart: '2026-12-07', today: '2026-12-13' }));
    const previous = completedTotal(weekDates('2026-11-30'));
    expect(close.comparison.previous.totals.total).toBe(previous);
    expect(close.comparison.difference).toBe(close.current.totals.total - previous);
    expect(close.comparison.percent).toBe(Math.round((close.comparison.difference / previous) * 1000) / 10);
    expect(describeChange(close.comparison)).toMatch(/%$/);
  });

  it('sin semana anterior no inventa un porcentaje', () => {
    const close = buildWeeklyClose(input({ workdays: board(SEED_HISTORY.filter(item => workdayDate(item) >= '2026-12-07')), weekStart: '2026-12-07' }));
    expect(close.comparison.percent).toBeNull();
    expect(describeChange(close.comparison)).toBe('Sin semana anterior para comparar');
  });

  it('una semana sin jornadas es un estado vacío', () => {
    const close = buildWeeklyClose(input({ weekStart: '2026-10-05' }));
    expect(close.empty).toBe(true);
    expect(close.current.totals.total).toBe(0);
  });

  it('cuenta las tiendas de la ruta que no recibieron visita', () => {
    const names = [...new Set(SEED_HISTORY.flatMap(item => item.visits.map(visit => visit.customer_name ?? '')))].filter(Boolean);
    const stores = [...names.slice(0, 2), 'Tienda Sin Visitar'].map((name, index) => ({
      id: String(index), name, address: '', municipality: 'Anapoima', coordinates: null as null, workerId: 'w1',
    }));
    const close = buildWeeklyClose(input({ stores }));
    expect(close.current.storesWithoutVisit).toEqual(['Tienda Sin Visitar']);
  });
});

describe('CSV del cierre semanal', () => {
  it('lleva BOM para Excel, separador «;» y los totales de la tabla', () => {
    const close = buildWeeklyClose(input());
    const text = weeklyCsv(close, 'Todo el equipo', 0);
    expect(text.startsWith('\uFEFF')).toBe(true);
    const lines = text.slice(1).split('\r\n');
    expect(lines[0]).toBe('Fecha;Día;Ventas (cant.);Total ventas;Cobrado;Fiado;Visitas;Tiendas visitadas;Tiendas con compra;Ausencias;Jornadas pendientes;Jornadas sin importar;Estado');
    const total = lines.find(line => line.startsWith('Total semana'))!;
    expect(total.split(';')[3]).toBe(String(Math.round(close.current.totals.total / 100)));
    expect(lines.filter(line => /^\d{4}-\d{2}-\d{2};/.test(line))).toHaveLength(7);
  });

  it('escapa comas, comillas, saltos y fórmulas en nombres', () => {
    const odd = [{ id: 'w1', name: '=Ana; "La Rápida"\nGómez', role: 'x' }];
    const items = board().map(item => ({ ...item, payload: { ...item.payload, worker: { ...item.payload.worker, id: 'w1' } } }));
    const close = buildWeeklyClose(input({ workers: [...odd, { id: 'w9', name: 'Otro', role: 'x' }], workdays: items }));
    const { rows } = weeklyCsvReport(close, '=Ana', 0);
    const line = weeklyCsv(close, '=Ana', 0).split('\r\n').find(item => item.includes('Vendedor:'))!;
    expect(rows.some(row => String(row[0]).includes('Vendedor:'))).toBe(true);
    expect(line).toContain('"Vendedor: =Ana; ""La Rápida""\nGómez"');
  });

  it('el nombre del archivo no arrastra tildes ni símbolos', () => {
    const close = buildWeeklyClose(input());
    expect(weeklyCsvReport(close, 'Andrés Rojas / Ñ', 0).filename).toBe('cierre-semanal-2026-11-30-andres-rojas-n.csv');
  });
});

describe('PDF del cierre semanal', () => {
  it('genera una hoja con el total y el aviso de cifra parcial', async () => {
    const { createWeeklyClosePdf } = await import('./weeklyClosePdf');
    const close = buildWeeklyClose(input({ weekStart: '2026-12-07', today: '2026-12-08' }));
    const pdf = createWeeklyClosePdf(close, 'Todo el equipo', 'Dulcería', new Date('2026-12-08T15:00:00Z'));
    const page = (pdf.internal.pages[1] as unknown as string[]).join('\n');
    expect(pdf.internal.pages.length - 1).toBe(1);
    expect(page).toContain('Total semana');
    expect(page).toContain('CIFRA PARCIAL');
    expect(new Uint8Array(pdf.output('arraybuffer')).length).toBeGreaterThan(1000);
  }, 30_000);

  it('dice los abonos en efectivo y cuánto recibir', async () => {
    const { createWeeklyClosePdf } = await import('./weeklyClosePdf');
    const close = buildWeeklyClose(input({ weekStart: '2026-12-07', today: '2026-12-08' }));
    close.current.totals.abonos = 500_000;
    const page = (createWeeklyClosePdf(close, 'Todo el equipo').internal.pages[1] as unknown as string[]).join('\n');
    expect(page).toContain('Abonos de fiado en efectivo');
    expect(page).toContain('Debes recibir');
  }, 30_000);
});

describe('fiado en el cierre semanal (Vendido = Cobrado + Fiado)', () => {
  /** Las jornadas con un fiado de 10.000 centésimas (100 pesos exactos) sobre la primera venta completada de cada una. */
  const withCredit = () => SEED_HISTORY.map(item => {
    const sale = item.sales.find(candidate => candidate.status === 'completed');
    return sale ? { ...item, creditSales: [{ id: `c-${item.shift.id}`, saleId: sale.id, storeName: 'Tienda', date: workdayDate(item), amount: 10_000 }] } : item;
  });

  it('suma el fiado por día, por vendedor y en el total de la semana', () => {
    const close = buildWeeklyClose(input({ workdays: board(withCredit()) }));
    const days = close.current.days.reduce((sum, day) => sum + day.credit, 0);
    const workers = close.current.workers.reduce((sum, worker) => sum + worker.credit, 0);
    expect(close.current.totals.credit).toBeGreaterThan(0);
    expect(close.current.totals.credit).toBe(days);
    expect(close.current.totals.credit).toBe(workers);
    // Cada jornada con venta completada aporta exactamente un fiado de 10.000.
    expect(close.current.totals.credit % 10_000).toBe(0);
  });

  it('el fiado de una venta anulada no cuenta', () => {
    const items = SEED_HISTORY.map(item => {
      const sale = item.sales[0];
      return sale ? {
        ...item,
        sales: item.sales.map((candidate, index) => index === 0 ? { ...candidate, status: 'cancelled' as const } : candidate),
        creditSales: [{ id: `c-${item.shift.id}`, saleId: sale.id, storeName: 'Tienda', date: workdayDate(item), amount: 999 }],
      } : item;
    });
    expect(buildWeeklyClose(input({ workdays: board(items) })).current.totals.credit).toBe(0);
  });

  it('sin fiados el total es cero y el CSV trae Cobrado = Total y Fiado = 0', () => {
    const close = buildWeeklyClose(input());
    expect(close.current.totals.credit).toBe(0);
    const total = weeklyCsv(close, 'Todo el equipo', 0).split('\r\n').find(line => line.startsWith('Total semana'))!.split(';');
    expect(total[4]).toBe(total[3]);
    expect(total[5]).toBe('0');
  });

  it('en el CSV Cobrado + Fiado suma el Total ventas', () => {
    const close = buildWeeklyClose(input({ workdays: board(withCredit()) }));
    const total = weeklyCsv(close, 'Todo el equipo', 0).split('\r\n').find(line => line.startsWith('Total semana'))!.split(';');
    expect(Number(total[4]) + Number(total[5])).toBe(Number(total[3]));
  });
});
