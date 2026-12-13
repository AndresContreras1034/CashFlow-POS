import { describe, expect, it } from 'vitest';
import { IDLE_LOGOUT_MS, idleExpired, passwordProblem, usernameProblem } from './auth';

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

describe('idleExpired', () => {
  it('cierra la sesión justo al cumplir el tiempo sin actividad', () => {
    expect(idleExpired(0, IDLE_LOGOUT_MS - 1)).toBe(false);
    expect(idleExpired(0, IDLE_LOGOUT_MS)).toBe(true);
    expect(idleExpired(1_000, 2_000, 500)).toBe(true);
  });
});
