import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import TrainingCenter from './TrainingCenter';
import { TrainingWelcome } from './TrainingWelcome';

const render = (element: React.ReactElement, url = '/training') =>
  renderToString(<MemoryRouter initialEntries={[url]}>{element}</MemoryRouter>);

describe('pantallas de capacitación', () => {
  it('la bienvenida aparece la primera vez', () => {
    const html = render(<TrainingWelcome />, '/sales');
    expect(html).toContain('Empezar capacitación');
    expect(html).toContain('Más tarde');
  });

  it('no estorba dentro de la propia capacitación', () => {
    expect(render(<TrainingWelcome />, '/training')).toBe('');
  });

  it('muestra la ruta de aprendizaje con los módulos de escritorio', () => {
    const html = render(<TrainingCenter />);
    expect(html).toContain('Ruta de aprendizaje');
    expect(html).toContain('Primeros pasos');
    expect(html).toContain('Glosario');
  });

  it('abre un módulo con lecciones, práctica y evaluación', () => {
    const html = render(<TrainingCenter />, '/training?m=pc-ventas');
    expect(html).toContain('Formas de pago');
    expect(html).toContain('Practica');
    expect(html).toContain('Evaluación');
    expect(html).toContain('Comprobar respuestas');
  });
});
