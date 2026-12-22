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

  it('muestra solo los módulos del celular, sin pestañas de computador', () => {
    const html = render(<TrainingCenter />);
    expect(html).toContain('Tu celular de vendedor');
    expect(html).toContain('Glosario');
    expect(html).not.toContain('En el computador');
    expect(html).not.toContain('En el celular');
    expect(html).not.toContain('Primeros pasos');
  });

  it('abre un módulo con lecciones, práctica y evaluación', () => {
    const html = render(<TrainingCenter />, '/training?m=movil-vender');
    expect(html).toContain('Cobra la venta');
    expect(html).toContain('Practicar');
    expect(html).toContain('Evaluación');
    expect(html).toContain('Comprobar respuestas');
  });

  it('un módulo del computador ya no se puede abrir', () => {
    const html = render(<TrainingCenter />, '/training?m=pc-ventas');
    expect(html).not.toContain('Formas de pago');
    expect(html).toContain('Tu celular de vendedor');
  });
});
