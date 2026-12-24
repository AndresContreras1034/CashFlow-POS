/**
 * ROL-04 (R4): contrato cruzado con el PC REAL. `agenda-rolePerDay-on.json` lo publicó el código real del PC
 * (`cross_contract_delivery.rs`, rama `feat/pc-rol-por-dia`, commit 503d102): roles 1=seller, 3=both, 6=deliverer.
 */
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseAgenda } from '../utils/agenda';
import { effectiveRole } from '../utils/effectiveRole';

const text = readFileSync(new URL('./cross-fixtures/pc-a-movil/agenda-rolePerDay-on.json', import.meta.url), 'utf8') as string;
const raw = JSON.parse(text);
const { agenda, skipped } = parseAgenda(text);

describe('PC real → celular: agenda con rolePerDay encendida', () => {
  it('capacidad encendida, dayRoles leídos tal cual y rol base seller (celular viejo conserva «Nueva venta»)', () => {
    expect(raw.capabilities.rolePerDay).toBe(1);
    expect(agenda.capabilities?.rolePerDay).toBe(true);
    expect(agenda.capabilities?.deliveryDetail).toBe(false);
    expect(agenda.dayRoles).toEqual({ '1': 'seller', '3': 'both', '6': 'deliverer' });
    expect(agenda.role).toBe('seller');
    expect(skipped).toBe(0);
    expect(agenda.weeks).toEqual(raw.weeks);
  });
  it('el rol efectivo de cada día de esa semana (2026-12-21 lunes … 2026-12-27 domingo)', () => {
    const days = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27'];
    // Entregas del fixture: martes (2), miércoles (3) y sábado (6). Martes: seller base + entregas = both (nunca se ocultan).
    expect(days.map(day => effectiveRole(agenda, day, true))).toEqual(['seller', 'both', 'both', 'seller', 'seller', 'deliverer', 'seller']);
  });
  it('con la capacidad apagada en el celular (guardada) manda el rol base todos los días', () => {
    const days = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27'];
    expect(days.map(day => effectiveRole(agenda, day, false))).toEqual(Array(7).fill('seller'));
  });
  it('orden alfabético de claves o cualquier otro: mismo resultado', () => {
    const reversed = JSON.stringify({ ...raw, dayRoles: Object.fromEntries(Object.entries(raw.dayRoles).reverse()) });
    expect(parseAgenda(reversed).agenda.dayRoles).toEqual(agenda.dayRoles);
  });
});
