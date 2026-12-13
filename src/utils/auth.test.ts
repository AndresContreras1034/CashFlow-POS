import { describe, expect, it } from 'vitest';
import { passwordProblem, usernameProblem } from './auth';

describe('passwordProblem', () => {
  it('exige longitud mínima y coincidencia', () => {
    expect(passwordProblem('corta')).toMatch(/al menos 8/);
    expect(passwordProblem('        ')).toMatch(/espacios/);
    expect(passwordProblem('suficiente', 'otra-cosa')).toMatch(/no coinciden/);
    expect(passwordProblem('suficiente', 'suficiente')).toBeNull();
    expect(passwordProblem('x'.repeat(129))).toMatch(/superar/);
  });
});

describe('usernameProblem', () => {
  it('acepta mayúsculas (se normalizan) y rechaza tildes y espacios', () => {
    expect(usernameProblem(' Ana.Perez ')).toBeNull();
    expect(usernameProblem('ab')).not.toBeNull();
    expect(usernameProblem('josé')).not.toBeNull();
    expect(usernameProblem('con espacio')).not.toBeNull();
  });
});
