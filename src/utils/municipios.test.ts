import { describe, expect, it } from 'vitest';
import {
  MUNICIPIOS, OTRO_MUNICIPIO, claveMunicipio, encontrarMunicipio, municipioFinal, municipioInicial, valorSelector,
} from './municipios';

describe('municipios', () => {
  it('trae los nombres canónicos acordados con el PC', () => {
    expect(MUNICIPIOS.map(item => item.nombre)).toEqual([
      'Bogotá', 'Girardot', 'Melgar', 'Tocaima', 'Apulo', 'La Mesa', 'Anapoima', 'Tena',
      'Mesitas del Colegio', 'San Antonio del Tequendama', 'Agua de Dios', 'Ricaurte',
    ]);
  });
  it('compara sin tildes, mayúsculas ni espacios', () => {
    expect(claveMunicipio('  BOGOTÁ ')).toBe('bogota');
    expect(encontrarMunicipio('  la   mesa ')?.nombre).toBe('La Mesa');
    expect(encontrarMunicipio('girardot')?.nombre).toBe('Girardot');
  });
  it('reconoce Mesitas y San Antonio como los canónicos', () => {
    expect(encontrarMunicipio('Mesitas')?.nombre).toBe('Mesitas del Colegio');
    expect(encontrarMunicipio('san antonio')?.nombre).toBe('San Antonio del Tequendama');
  });
  it('un municipio fuera de lista va a «Otro…»', () => {
    expect(encontrarMunicipio('Fusagasugá')).toBeNull();
    expect(valorSelector('Fusagasugá')).toBe(OTRO_MUNICIPIO);
    expect(valorSelector('')).toBe('');
    expect(valorSelector('tena')).toBe('Tena');
  });
  it('el valor guardado: canónico, «otro» recortado o el defecto', () => {
    expect(municipioFinal('Melgar', '')).toBe('Melgar');
    expect(municipioFinal(OTRO_MUNICIPIO, '  Fusagasugá ')).toBe('Fusagasugá');
    expect(municipioFinal(OTRO_MUNICIPIO, '  ')).toBe('Bogotá');
    expect(municipioFinal('', '')).toBe('Bogotá');
  });
  it('valor inicial: último usado, luego la ruta, luego Bogotá', () => {
    const ruta = [{ municipality: 'Tocaima' }, { municipality: 'tocaima ' }, { municipality: 'Melgar' }];
    expect(municipioInicial('Girardot', ruta)).toBe('Girardot');
    expect(municipioInicial(null, ruta)).toBe('Tocaima');
    expect(municipioInicial('', [])).toBe('Bogotá');
  });
});
