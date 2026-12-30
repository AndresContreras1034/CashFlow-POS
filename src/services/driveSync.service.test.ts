import { describe, expect, it } from 'vitest';
import { MOCK_INITIAL_WORKDAYS } from '../utils/testing/workdayFixtures';
import {
  buildAcks, unresolvedKey, describePublish, describeRemoteTest, isDriveActive, isValidPublishTime, pendingDriveFiles, resultOfError, resultOfReport, toImportFiles,
  type DriveFile, type DriveStatus, type ExportResult,
} from './driveSync.service';
import type { WorkdayImportReport } from './workdayImport.service';

const workday = MOCK_INITIAL_WORKDAYS[0];
const file = (name: string): DriveFile => ({
  fileName: name, relativePath: `jornadas/v1/${name}`, sha256: 'abc', raw: JSON.stringify(workday),
});
const item = (fileName: string, status: 'ready' | 'duplicate' | 'invalid', extra: Record<string, unknown> = {}) => ({
  fileName, status, errors: [] as string[], reason: null as string | null,
  workday: status === 'ready' ? workday : null, ...extra,
});
const report = (over: Partial<WorkdayImportReport>): WorkdayImportReport => ({
  export_id: 'e', device_id: 'd', imported: [], rejected: [], skipped: [], replayed: false, signed: false,
  device_fingerprint: null, price_reference: null, price_warnings: [], negative_stock: [], ...over,
});

describe('driveSync.service', () => {
  it('construye ImportFile y marca el JSON roto', () => {
    const good = file('a.json');
    const bad = { ...file('b.json'), raw: '{no' };
    const [a, b] = toImportFiles([good, bad]);
    expect(a.fileName).toBe('v1/a.json');
    expect(a.parseError).toBeUndefined();
    expect(b.parseError).toBeDefined();
  });

  it('cuenta pendientes', () => {
    expect(pendingDriveFiles(null)).toBe(0);
    expect(pendingDriveFiles({ ready: 2, errors: 1 } as never)).toBe(3);
  });

  it('clasifica el resultado de la importación', () => {
    expect(resultOfReport(report({ replayed: true })).kind).toBe('received');
    expect(resultOfReport(report({})).kind).toBe('received');
    expect(resultOfReport(report({ rejected: [{ source_sale_id: 's', reason: 'sin stock', retryable: true }] })).kind).toBe('error');
    expect(resultOfReport(report({ rejected: [{ source_sale_id: 's', reason: 'dato', retryable: false }] })).kind).toBe('received');
    expect(resultOfError(new Error('Firma inválida (código JOR-FIRMA)')).kind).toBe('rejected');
    expect(resultOfError('ya importada (código JOR-DUPLICADA)').kind).toBe('rejected');
    expect(resultOfError('conexión perdida').kind).toBe('error');
  });

  it('jornada recibida se confirma como processed', () => {
    const results = new Map<string, ExportResult>([[workday.export_id, { kind: 'received' }]]);
    const acks = buildAcks([file('a.json')], [item('v1/a.json', 'ready')], results);
    expect(acks).toEqual([{ relativePath: 'jornadas/v1/a.json', sha256: 'abc', exportIds: [workday.export_id], outcome: 'processed' }]);
  });

  it('un archivo con varios días usa el nombre con sufijo', () => {
    const results = new Map<string, ExportResult>([[workday.export_id, { kind: 'received' }]]);
    const acks = buildAcks([file('a.json')], [item('v1/a.json (1/2)', 'ready'), item('v1/a.json (2/2)', 'duplicate')], results);
    expect(acks).toHaveLength(1);
    expect(acks[0].outcome).toBe('processed');
  });

  it('error de base deja el archivo reintentable y el rechazo definitivo lo aparta', () => {
    const err = new Map<string, ExportResult>([[workday.export_id, { kind: 'error', reason: 'bd' }]]);
    expect(buildAcks([file('a.json')], [item('v1/a.json', 'ready')], err)[0].outcome).toBe('error');
    const rej = new Map<string, ExportResult>([[workday.export_id, { kind: 'rejected', reason: 'firma' }]]);
    const [ack] = buildAcks([file('a.json')], [item('v1/a.json', 'ready')], rej);
    expect(ack.outcome).toBe('rejected');
    expect(ack.reason).toBe('firma');
  });

  it('un archivo inválido en la vista previa se rechaza; sin decisión no hay ack', () => {
    const invalid = buildAcks([file('a.json')], [item('v1/a.json', 'invalid', { errors: ['falta fecha'] })], new Map());
    expect(invalid[0].outcome).toBe('rejected');
    expect(buildAcks([file('a.json')], [item('v1/a.json', 'ready')], new Map())).toEqual([]);
  });

  it('valida la hora de publicación', () => {
    for (const ok of ['06:00', '23:59', '00:00']) expect(isValidPublishTime(ok)).toBe(true);
    for (const bad of ['6:00', '24:00', '12:60', '', 'ab:cd']) expect(isValidPublishTime(bad)).toBe(false);
  });

  it('describe la publicación', () => {
    expect(describePublish({ published: [], unchanged: 3, archived: 0, errors: [] })).toContain('no hubo cambios');
    expect(describePublish({ published: ['a', 'b'], unchanged: 0, archived: 0, errors: [] })).toContain('2 archivo(s)');
    expect(describePublish({ published: [], unchanged: 0, archived: 0, errors: ['x'] })).toContain('Con error: x');
  });

  it('Drive está activo solo con la conexión directa', () => {
    const base = { remoteUrl: null } as DriveStatus;
    expect(isDriveActive(null)).toBe(false);
    expect(isDriveActive(base)).toBe(false);
    expect(isDriveActive({ ...base, remoteUrl: 'https://script.example/exec' })).toBe(true);
  });

  it('hay sincronización activa con el relé aunque no haya Drive, y Drive guardado no cuenta si solo se usa el relé', () => {
    const drive = { remoteUrl: 'https://script.example/exec', transportMode: 'drive', relayActive: false } as DriveStatus;
    expect(isDriveActive({ ...drive, transportMode: 'both' })).toBe(true);
    expect(isDriveActive({ ...drive, remoteUrl: null, transportMode: 'relay', relayActive: true })).toBe(true);
    expect(isDriveActive({ ...drive, transportMode: 'relay', relayActive: false })).toBe(false);
    expect(isDriveActive({ ...drive, remoteUrl: null, relayActive: false })).toBe(false);
  });

  it('describe la prueba de conexión sin datos técnicos', () => {
    expect(describeRemoteTest({ files: 0 })).toContain('Todavía no hay archivos');
    expect(describeRemoteTest({ files: 4 })).toContain('4 archivo(s)');
  });
});

describe('copias de la misma jornada (Drive y relé)', () => {
  const key = workday.export_id;
  const files = [file('a.json'), file('relay_b.json')];
  const items = [item('v1/a.json', 'ready'), item('v1/relay_b.json', 'duplicate', { workday })];

  it('si la original falla o queda con ventas por resolver, la copia no se confirma como recibida', () => {
    const acks = buildAcks(files, items, new Map<string, ExportResult>([[key, { kind: 'error', reason: 'bd' }]]));
    expect(acks.map(ack => ack.outcome)).toEqual(['error', 'error']);
  });

  it('sin decisión sobre la original (celular sin aceptar) no se confirma ninguna', () => {
    expect(buildAcks(files, items, new Map())).toEqual([]);
  });

  it('original recibida: las dos se procesan; rechazada: las dos se apartan', () => {
    const ok = buildAcks(files, items, new Map<string, ExportResult>([[key, { kind: 'received' }]]));
    expect(ok.map(ack => ack.outcome)).toEqual(['processed', 'processed']);
    const no = buildAcks(files, items, new Map<string, ExportResult>([[key, { kind: 'rejected', reason: 'x' }]]));
    expect(no.map(ack => ack.outcome)).toEqual(['rejected', 'rejected']);
  });

  it('ya recibida en otra vuelta pero con ventas por resolver: se queda', () => {
    const later = [item('v1/a.json', 'duplicate', { workday })];
    const pending = new Set([unresolvedKey(workday.source.device_id, key)]);
    expect(buildAcks([files[0]], later, new Map(), pending)[0].outcome).toBe('error');
    expect(buildAcks([files[0]], later, new Map())[0].outcome).toBe('processed');
  });

  it('JOR-BASE es un rechazo definitivo', () => {
    expect(resultOfError('Esta jornada es de otra base de datos (código JOR-BASE)').kind).toBe('rejected');
  });
});
