import { describe, expect, it } from 'vitest';
import { filterSections } from './settingsSearch';

const groups = [
  { title: 'Mi negocio', items: [{ label: 'Ticket', hint: 'Qué sale en el recibo', keywords: 'impresora' }] },
  { title: 'Sistema', items: [{ label: 'Usuarios', hint: 'Acceso y contraseñas' }] },
];

describe('filterSections', () => {
  it('sin texto deja todo', () => {
    expect(filterSections(groups, '  ')).toBe(groups);
  });

  it('busca en nombre, descripción y palabras clave, sin tildes', () => {
    expect(filterSections(groups, 'IMPRESORA')[0].items[0].label).toBe('Ticket');
    expect(filterSections(groups, 'contrasenas').map(g => g.title)).toEqual(['Sistema']);
  });

  it('quita los grupos sin coincidencias', () => {
    expect(filterSections(groups, 'zzz')).toEqual([]);
  });
});
