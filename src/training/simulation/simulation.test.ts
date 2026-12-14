import { describe, expect, it } from 'vitest';
import { TRAINING_MODULES } from '../content';
import { readTimeMs, stateAt, stateDuring, validateSimulation, type Simulation } from './engine';
import { SIMULATIONS, simulationsFor } from './simulations';

describe('simulaciones de la capacitación', () => {
  it.each(SIMULATIONS.map(sim => [sim.id, sim] as const))('%s está bien armada', (_id, sim) => {
    expect(validateSimulation(sim)).toEqual([]);
  });

  it('cada simulación pertenece a un módulo que existe y del mismo público', () => {
    for (const sim of SIMULATIONS) {
      const module = TRAINING_MODULES.find(item => item.id === sim.moduleId);
      expect(module, sim.id).toBeDefined();
      expect(module?.audience, sim.id).toBe(sim.frame);
    }
  });

  it('hay simulaciones para escritorio y para celular, con ids únicos', () => {
    expect(new Set(SIMULATIONS.map(sim => sim.id)).size).toBe(SIMULATIONS.length);
    expect(SIMULATIONS.some(sim => sim.frame === 'pc')).toBe(true);
    expect(SIMULATIONS.some(sim => sim.frame === 'movil')).toBe(true);
    expect(simulationsFor('pc-inventario')).toHaveLength(1);
  });

  it('el estado acumula lo que escribió y lo que apareció', () => {
    const sim: Simulation = {
      id: 'prueba', moduleId: 'prueba', title: 'Prueba', summary: '', frame: 'pc',
      screens: [{
        id: 'a', title: 'A', elements: [
          { id: 'buscar', kind: 'field', label: 'Buscar' },
          { id: 'fila', kind: 'row', label: 'Fila', hidden: true },
          { id: 'total', kind: 'tile', label: 'Total', value: '0' },
        ],
      }],
      steps: [
        { screen: 'a', target: 'buscar', type: 'gomitas', say: 'Busca.', show: ['fila'] },
        { screen: 'a', target: 'fila', say: 'Agrega.', set: { total: '5' } },
      ],
    };
    expect(stateAt(sim, 0).visible.has('fila')).toBe(false);
    expect(stateAt(sim, 0).values.total).toBe('0');
    const afterTwo = stateAt(sim, 2);
    expect(afterTwo.values.buscar).toBe('gomitas');
    expect(afterTwo.values.total).toBe('5');
    // Durante un paso ya se ven sus cambios, pero la pantalla sigue siendo la del paso.
    const during = stateDuring(sim, 1);
    expect(during.values.total).toBe('5');
    expect(during.step?.target).toBe('fila');
    expect(stateAt(sim, sim.steps.length).step).toBeNull();
  });

  it('cambia de pantalla según el paso', () => {
    const sim = SIMULATIONS.find(item => item.id === 'sim-pc-inventario')!;
    expect(stateAt(sim, 0).screen.id).toBe('list');
    expect(stateAt(sim, 1).screen.id).toBe('form');
    expect(stateAt(sim, sim.steps.length).screen.id).toBe('detail');
  });

  it('detecta una simulación mal armada', () => {
    const base = SIMULATIONS[0];
    const broken = { ...base, steps: [{ ...base.steps[0], target: 'no-existe' }] };
    expect(validateSimulation(broken).length).toBeGreaterThan(0);
    expect(readTimeMs('hola')).toBe(2200);
    expect(readTimeMs('x'.repeat(100))).toBe(5500);
  });
});
