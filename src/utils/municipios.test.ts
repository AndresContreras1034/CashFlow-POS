import { describe, expect, it } from 'vitest';
import {
  MUNICIPIOS_BASE, OTRO, SIN_ELEGIR, canonizar, clave, componerDireccion, estadoInicial,
  listaMunicipios, partirDireccion, planUnificar, resolverDireccion, sinTildes,
} from './municipios';

describe('municipios', () => {
  it('trae los municipios que cita el usuario y marca los sugeridos', () => {
    const nombres = MUNICIPIOS_BASE.map(m => m.nombre);
    for (const n of ['Bogotá', 'Girardot', 'Melgar', 'Tocaima', 'Apulo', 'La Mesa', 'Tena', 'Mesitas del Colegio', 'San Antonio del Tequendama']) {
      expect(nombres).toContain(n);
      expect(MUNICIPIOS_BASE.find(m => m.nombre === n)?.sugerido).toBeUndefined();
    }
    expect(MUNICIPIOS_BASE.filter(m => m.sugerido).map(m => m.nombre)).toEqual(['Anapoima', 'Agua de Dios', 'Ricaurte']);
    expect(MUNICIPIOS_BASE.every(m => m.departamento)).toBe(true);
  });

  it('compara sin tildes, mayúsculas ni espacios', () => {
    expect(sinTildes('Bogotá')).toBe('Bogota');
    expect(clave('  LA   Mesa ')).toBe('la mesa');
    expect(canonizar('bogota')).toBe('Bogotá');
    expect(canonizar('MELGAR ')).toBe('Melgar');
    expect(canonizar('Mesitas')).toBe('Mesitas del Colegio');
    expect(canonizar('mesitas del colegio')).toBe('Mesitas del Colegio');
    expect(canonizar('San Antonio')).toBe('San Antonio del Tequendama');
    expect(canonizar('Fusagasugá')).toBeNull();
    expect(canonizar('')).toBeNull();
  });

  it('reconoce los añadidos por el usuario', () => {
    expect(canonizar('fusagasuga', ['Fusagasugá'])).toBe('Fusagasugá');
    expect(listaMunicipios(['Fusagasugá', 'melgar'])).toHaveLength(MUNICIPIOS_BASE.length + 1);
  });

  it('parte la dirección en calle y municipio', () => {
    expect(partirDireccion('Calle 4 #5-6, melgar ')).toEqual({ calle: 'Calle 4 #5-6', municipio: 'Melgar', conocido: true });
    expect(partirDireccion('Calle 5, La Mesa, Cundinamarca')).toEqual({ calle: 'Calle 5', municipio: 'La Mesa', conocido: true });
    expect(partirDireccion('Cra 1, Bogotá, D.C.').municipio).toBe('Bogotá');
    expect(partirDireccion('Calle 4, Fusagasugá')).toEqual({ calle: 'Calle 4', municipio: 'Fusagasugá', conocido: false });
    expect(partirDireccion('Calle 4 sin coma')).toEqual({ calle: 'Calle 4 sin coma', municipio: null, conocido: false });
    expect(partirDireccion(null).municipio).toBeNull();
    expect(partirDireccion('Tena')).toEqual({ calle: '', municipio: 'Tena', conocido: true });
  });

  it('compone la dirección', () => {
    expect(componerDireccion('Calle 4', 'Melgar')).toBe('Calle 4, Melgar');
    expect(componerDireccion('', 'Melgar')).toBe('Melgar');
    expect(componerDireccion(' Calle 4 ', null)).toBe('Calle 4');
  });
});

describe('estado del formulario', () => {
  it('tienda nueva: arranca con el valor por defecto (Bogotá) y no bloquea si se deja vacío', () => {
    const estado = estadoInicial(null, true);
    expect(estado.seleccion).toBe('Bogotá');
    const sin = resolverDireccion({ calle: '', seleccion: SIN_ELEGIR, otro: '' });
    expect(sin).toMatchObject({ direccion: null, municipio: null });
    expect(resolverDireccion({ calle: 'Calle 4', seleccion: SIN_ELEGIR, otro: '' }).direccion).toBe('Calle 4');
  });

  it('tienda existente: normaliza solo al editar y no inventa municipio', () => {
    expect(estadoInicial('Calle 4, melgar ', false)).toEqual({ calle: 'Calle 4', seleccion: 'Melgar', otro: '' });
    expect(estadoInicial('Calle 4 sin coma', false)).toEqual({ calle: 'Calle 4 sin coma', seleccion: SIN_ELEGIR, otro: '' });
    expect(estadoInicial('Calle 4, Fusagasugá', false)).toEqual({ calle: 'Calle 4', seleccion: OTRO, otro: 'Fusagasugá' });
  });

  it('«Otro…»: canoniza si ya existe y marca como nuevo si no', () => {
    expect(resolverDireccion({ calle: 'Calle 4', seleccion: OTRO, otro: 'tocaima' })).toMatchObject({ direccion: 'Calle 4, Tocaima', esNuevo: false });
    expect(resolverDireccion({ calle: 'Calle 4', seleccion: OTRO, otro: ' Fusagasugá ' })).toMatchObject({ direccion: 'Calle 4, Fusagasugá', esNuevo: true });
    expect(resolverDireccion({ calle: 'Calle 4', seleccion: OTRO, otro: '' }).direccion).toBe('Calle 4');
  });

  it('no duplica ni contradice un municipio ya escrito en la calle', () => {
    expect(resolverDireccion({ calle: 'Calle 4, La Mesa', seleccion: 'La Mesa', otro: '' }).direccion).toBe('Calle 4, La Mesa');
    expect(resolverDireccion({ calle: 'Calle 4, la mesa', seleccion: SIN_ELEGIR, otro: '' }).direccion).toBe('Calle 4, La Mesa');
    expect(resolverDireccion({ calle: 'Calle 4, La Mesa', seleccion: 'Bogotá', otro: '' }).error).toMatch(/La Mesa/);
  });
});

describe('unificar municipios', () => {
  it('propone solo cambios reales y nunca toca lo desconocido o sin municipio', () => {
    const plan = planUnificar([
      { id: 1, address: 'Calle 4, melgar ' },
      { id: 2, address: 'Calle 5, Melgar' },
      { id: 3, address: 'Cra 1, Mesitas' },
      { id: 4, address: 'Cra 2, Fusagasugá' },
      { id: 5, address: 'Sin coma' },
      { id: 6, address: null },
      { id: 7, address: 'Calle 9, La Mesa, Cundinamarca' },
    ]);
    expect(plan).toEqual([
      { id: 1, antes: 'Calle 4, melgar ', despues: 'Calle 4, Melgar' },
      { id: 3, antes: 'Cra 1, Mesitas', despues: 'Cra 1, Mesitas del Colegio' },
      { id: 7, antes: 'Calle 9, La Mesa, Cundinamarca', despues: 'Calle 9, La Mesa' },
    ]);
  });
});
