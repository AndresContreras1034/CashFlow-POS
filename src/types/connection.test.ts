import { describe, expect, it } from 'vitest';
import { describeTest } from './connection';

describe('describeTest', () => {
  const base = { server_version: '18.1 (Debian 18.1-1)', app_schema_version: 43, can_create: true };

  it('explica que una base vacía se prepara al conectar', () => {
    expect(describeTest({ ...base, schema_version: null })).toBe(
      'PostgreSQL 18.1. La base está vacía: las tablas se crean al conectar.',
    );
  });

  it('avisa que una base antigua se actualizará', () => {
    expect(describeTest({ ...base, schema_version: 40 })).toContain('de la versión 40 a la 43');
  });

  it('confirma una base al día', () => {
    expect(describeTest({ ...base, schema_version: 43 })).toContain('al día');
  });
});
