import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
vi.mock('../../services/customers.service', () => ({
  applyCustomerImport: vi.fn(),
  previewCustomerImport: vi.fn(),
}));

import { CustomerImportDialog } from './CustomerImportDialog';

describe('R-3 · diálogo «Importar tiendas»', () => {
  it('inicio: explica el formato, ofrece ejemplo, archivo y municipio, y no deja aplicar sin vista previa', () => {
    const html = renderToStaticMarkup(<CustomerImportDialog onClose={() => undefined} onApplied={() => undefined} />);
    expect(html).toContain('Importar tiendas');
    expect(html).toContain('nombre,direccion,barrio,municipio,telefono,notas');
    expect(html).toContain('Elegir archivo CSV');
    expect(html).toContain('Ver un ejemplo');
    expect(html).toContain('No agregar ninguno');
    expect(html).toContain('al final de la dirección');
    expect(html).toMatch(/<button[^>]*disabled[^>]*><span>Aplicar<\/span><\/button>/);
    expect(html).not.toContain('Filas con error');
  });
});
