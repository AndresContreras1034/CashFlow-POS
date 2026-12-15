/**
 * Semana de demostración del equipo: 6 jornadas (2026-12-09 a 2026-12-14) por
 * vendedor, deterministas (semilla fija por vendedor y día). Usa el mismo
 * armado que `equipoDemo.ts`. Ver `scripts/demo-semana.ts`.
 */
import type { PaymentMethod } from '../types';
import type { Sku } from './datosDemo';
import { EQUIPO, type EquipoMember, type PlannedVisit } from './equipoDemo';

export const SEMANA_DAYS = ['2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14'] as const;

/** Rango de unidades por línea según el producto (cada línea de pocas unidades). */
const RANGE: Record<Sku, [number, number, number]> = {
  // [mínimo, máximo, peso de aparición]
  BON: [2, 4, 6], COF: [2, 4, 3], SUP: [2, 4, 3], JET: [1, 3, 5], TRU: [1, 2, 3],
  COC: [1, 3, 4], BOC: [1, 3, 5], MAN: [1, 3, 5], JUM: [1, 3, 3], ARE: [1, 2, 3],
};
const SKUS = Object.keys(RANGE) as Sku[];

const NO_SALE: { outcome: 'closed' | 'no_sale'; reason: NonNullable<PlannedVisit['reason']>; notes: string }[] = [
  { outcome: 'closed', reason: 'closed', notes: 'Local cerrado, sin nadie atendiendo' },
  { outcome: 'no_sale', reason: 'has_stock', notes: 'Todavía tiene mercancía del pedido anterior' },
  { outcome: 'no_sale', reason: 'price', notes: 'Pide mejor precio en el arequipe y el bocadillo' },
  { outcome: 'no_sale', reason: 'owner_absent', notes: 'No estaba el dueño; vuelve a pasar mañana' },
  { outcome: 'closed', reason: 'closed', notes: 'Cerrado por reformas del local' },
];

/** Generador pseudoaleatorio pequeño (mulberry32) con semilla de texto. */
function rng(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) { h = Math.imul(h ^ seed.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hhmm = (total: number): string => `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;

export function planDay(member: EquipoMember, day: string): PlannedVisit[] {
  const rand = rng(`${member.worker.id}|${day}`);
  const int = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));
  const count = int(4, 6);
  // Orden de tiendas distinto cada día; cada tienda una sola vez.
  const order = [0, 1, 2, 3, 4, 5].map(store => ({ store, key: rand() })).sort((a, b) => a.key - b.key).map(x => x.store).slice(0, count);
  const noSaleVisits = new Set<number>();
  const wanted = count >= 5 ? int(1, 2) : int(0, 1);
  while (noSaleVisits.size < wanted) noSaleVisits.add(int(1, count - 1));
  let clock = 7 * 60 + 30 + int(0, 40);
  return order.map((store, index): PlannedVisit => {
    const arrive = hhmm(clock);
    let plan: PlannedVisit;
    if (noSaleVisits.has(index)) {
      const motive = NO_SALE[int(0, NO_SALE.length - 1)];
      plan = { store, arrive, minutes: int(6, 12), ...motive };
    } else {
      const nLines = rand() < 0.7 ? 2 : 3;
      const pool = SKUS.flatMap(sku => Array<Sku>(RANGE[sku][2]).fill(sku));
      const chosen: Sku[] = [];
      while (chosen.length < nLines) {
        const sku = pool[int(0, pool.length - 1)];
        if (!chosen.includes(sku)) chosen.push(sku);
      }
      const pay: PaymentMethod = rand() < 0.65 ? 'cash' : 'transfer';
      plan = { store, arrive, minutes: int(15, 26), lines: chosen.map((sku): [Sku, number] => [sku, int(RANGE[sku][0], RANGE[sku][1])]), pay };
    }
    clock += plan.minutes + int(38, 70);
    return plan;
  });
}

export const planSemana = (member: EquipoMember): { day: string; plan: PlannedVisit[] }[] =>
  SEMANA_DAYS.map(day => ({ day, plan: planDay(member, day) }));

export { EQUIPO };
