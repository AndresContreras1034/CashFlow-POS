import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import TrainingCenter from '../TrainingCenter';
import { SimulationPlayer } from './Simulation';
import { SIMULATIONS } from './simulations';

const noop = () => undefined;
const html = (element: React.ReactElement) => renderToString(element).replace(/<!-- -->/g, '');

describe('reproductor de simulaciones', () => {
  it.each(SIMULATIONS.map(sim => [sim.id, sim] as const))('%s se dibuja en los dos modos', (_id, sim) => {
    for (const initialMode of ['watch', 'try'] as const) {
      const out = html(
        <SimulationPlayer sim={sim} initialMode={initialMode} rate={1} voiceName={null} onFinish={noop} onClose={noop} />,
      );
      expect(out).toContain(sim.title);
      expect(out).toContain(`Paso 1 de ${sim.steps.length}`);
      expect(out).toContain(sim.steps[0].say.replace(/&/g, '&amp;'));
      // El primer elemento a tocar está resaltado.
      expect(out).toContain(`data-sim-id="${sim.steps[0].target}"`);
      expect(out).toContain('is-target');
    }
  });

  it('en "Hazlo tú" los elementos se pueden tocar y en "Mírame" no', () => {
    const sim = SIMULATIONS[0];
    const props = { sim, rate: 1, voiceName: null, onFinish: noop, onClose: noop };
    expect(html(<SimulationPlayer {...props} initialMode="try" />)).toContain('role="button"');
    expect(html(<SimulationPlayer {...props} initialMode="watch" />)).not.toContain('role="button"');
  });

  it('los módulos con simulación la ofrecen', () => {
    const page = html(
      <MemoryRouter initialEntries={['/training?m=pc-inventario']}><TrainingCenter /></MemoryRouter>,
    );
    expect(page).toContain('Práctica simulada');
    expect(page).toContain('Mírame');
    expect(page).toContain('Hazlo tú');
  });
});
