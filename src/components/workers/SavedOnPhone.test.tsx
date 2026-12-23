import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SavedOnPhoneView } from './SavedOnPhone';

describe('SavedOnPhoneView', () => {
  it('con internet solo dice que quedó guardada', () => {
    const html = renderToString(<SavedOnPhoneView unsent={4} online />);
    expect(html).toContain('Guardada en tu celular aunque se apague');
    expect(html).not.toContain('Sin internet');
  });
  it('sin internet dice cuántas esperan', () => {
    const html = renderToString(<SavedOnPhoneView unsent={3} online={false} />);
    expect(html).toContain('Guardada en tu celular aunque se apague');
    expect(html).toContain('Sin internet: 3 ventas esperan para enviarse');
  });
});
