import { describe, expect, it } from 'vitest';
import {
  agoText, buildSyncOverview, capabilityRows, NOT_AVAILABLE, storageBar, workdaysBetween, worstLight,
  type DriveInput, type OverviewInput, type RelayInput,
} from './syncHealth';

const NOW = Date.parse('2026-12-23T15:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

const drive = (over: Partial<DriveInput> = {}): DriveInput => ({
  remoteUrl: 'https://script/exec', transportMode: 'drive', relayActive: false, lastCheckAt: ago(1), lastError: null,
  lastPublishAt: ago(60), lastPublishError: null, ready: 0, errors: 0, processed: 10, rejected: 0, unreadable: 0, ...over,
});
const relay = (over: Partial<RelayInput> = {}): RelayInput => ({
  mode: 'relay', enrolled: true, lastOkAt: ago(1), lastError: null, pollsToday: 10, pollCap: 1000, alerts: [], ...over,
});
const base = (over: Partial<OverviewInput> = {}): OverviewInput => ({
  now: NOW, today: '2026-12-23', drive: drive(), relay: null,
  inventory: { products: 120, generatedOn: '2026-12-23', skippedWithoutBarcode: 0 },
  workers: [{ id: 'V001', name: 'Ana' }],
  workdays: [{ workerId: 'V001', deviceId: 'D1', exportId: 'E1', date: '2026-12-22', receivedOn: '2026-12-22' }],
  pendingSales: [], deliveryRejections: [], openEdits: [], capabilities: null, ...over,
});

describe('worstLight', () => {
  it('toma el peor y ignora gris salvo que todo sea gris', () => {
    expect(worstLight(['green', 'amber'])).toBe('amber');
    expect(worstLight(['grey', 'green'])).toBe('green');
    expect(worstLight(['amber', 'red', 'green'])).toBe('red');
    expect(worstLight(['grey'])).toBe('grey');
    expect(worstLight([])).toBe('grey');
  });
});

describe('agoText / workdaysBetween', () => {
  it('redacta el tiempo', () => {
    expect(agoText(null)).toBe('nunca');
    expect(agoText(0)).toBe('hace un momento');
    expect(agoText(5)).toBe('hace 5 min');
    expect(agoText(120)).toBe('hace 2 h');
    expect(agoText(3000)).toBe('hace 2 d');
  });
  it('no cuenta domingos', () => {
    expect(workdaysBetween('2026-12-19', '2026-12-22')).toBe(2); // sáb→dom→lun→mar: lun y mar
    expect(workdaysBetween('2026-12-22', '2026-12-22')).toBe(0);
    expect(workdaysBetween('2026-12-23', '2026-12-22')).toBe(0);
  });
});

describe('storageBar', () => {
  it('es null sin dato (pendiente de backend)', () => {
    expect(storageBar(null)).toBeNull();
    expect(storageBar({})).toBeNull();
    expect(storageBar({ storageUsedRatio: Number.NaN })).toBeNull();
  });
  it('avisa desde el 70 % y es crítico desde el 90 %', () => {
    expect(storageBar({ storageUsedRatio: 0.5 })).toMatchObject({ pct: 50, warn: false, critical: false });
    expect(storageBar({ storageUsedRatio: 0.7 })).toMatchObject({ pct: 70, warn: true, critical: false });
    expect(storageBar({ storageUsedRatio: 0.95, storageBytes: 2_097_152 })).toMatchObject({ pct: 95, critical: true });
    expect(storageBar({ storageUsedRatio: 0.95, storageBytes: 2_097_152 })?.text).toContain('2.0 MB');
    expect(storageBar({ storageUsedRatio: 3 })?.pct).toBe(100);
  });
});

describe('buildSyncOverview', () => {
  it('todo bien → verde y «Todo al día»', () => {
    const view = buildSyncOverview(base());
    expect(view.light).toBe('green');
    expect(view.headline).toMatch(/^Todo al día/);
    expect(view.issueCount).toBe(0);
    expect(view.channels[0].light).toBe('green');
    expect(view.channels[1].light).toBe('grey');
  });

  it('Drive: ciclo viejo → ámbar y luego rojo; error → rojo', () => {
    expect(buildSyncOverview(base({ drive: drive({ lastCheckAt: ago(30) }) })).channels[0].light).toBe('amber');
    expect(buildSyncOverview(base({ drive: drive({ lastCheckAt: ago(90) }) })).channels[0].light).toBe('red');
    expect(buildSyncOverview(base({ drive: drive({ lastCheckAt: null }) })).channels[0].light).toBe('red');
    const err = buildSyncOverview(base({ drive: drive({ lastError: 'sin red' }) })).channels[0];
    expect(err.light).toBe('red');
    expect(err.details.join(' ')).toContain('sin red');
    expect(err.goTo?.section).toBe('sync');
  });

  it('Drive: jornadas nuevas por traer → ámbar', () => {
    const row = buildSyncOverview(base({ drive: drive({ ready: 2 }) })).channels[0];
    expect(row.light).toBe('amber');
    expect(row.summary).toContain('2 jornadas nuevas');
  });

  it('explica en texto simple las jornadas por traer y las consultas del día', () => {
    const drive_ = buildSyncOverview(base({ drive: drive({ ready: 2 }) })).channels[0];
    expect(drive_.details.join('|')).toContain('«jornadas nuevas por traer»');
    const rele = buildSyncOverview(base({ drive: drive({ relayActive: true }), relay: relay({ pollsToday: 5, pollCap: 2880 }) })).channels[1];
    const text = rele.details.join('|');
    expect(text).toContain('Consultas hoy: 5 de 2880');
    expect(text).toContain('permite 2880 al día');
  });

  it('Relé: ilegibles → rojo con texto claro', () => {
    const view = buildSyncOverview(base({ drive: drive({ transportMode: 'relay', relayActive: true, unreadable: 1 }), relay: relay() }));
    expect(view.channels[0].light).toBe('grey');
    expect(view.channels[1].light).toBe('red');
    expect(view.channels[1].summary).toContain('1 mensaje que el PC no puede abrir');
  });

  it('Relé: alertas, almacenamiento y «no disponible»', () => {
    const sinDato = buildSyncOverview(base({ drive: drive({ relayActive: true }), relay: relay() })).channels[1];
    expect(sinDato.details.join('|')).toContain(`Almacenamiento del relé: ${NOT_AVAILABLE}`);
    expect(sinDato.light).toBe('green');
    const aviso = buildSyncOverview(base({ drive: drive({ relayActive: true }), relay: relay({ storageUsedRatio: 0.75 }) }));
    expect(aviso.channels[1].light).toBe('amber');
    expect(aviso.storage?.warn).toBe(true);
    const grave = buildSyncOverview(base({ drive: drive({ relayActive: true }), relay: relay({ alerts: [{ code: 'x', level: 'critical', title: 'Clave', message: 'm' }] }) }));
    expect(grave.channels[1].light).toBe('red');
    const info = buildSyncOverview(base({ drive: drive({ relayActive: true }), relay: relay({ alerts: [{ code: 'x', level: 'info', title: 'Celular nuevo', message: 'm' }] }) }));
    expect(info.channels[1].light).toBe('green');
    expect(sinDato.details.join('|')).toContain('Por qué no hay dato');
    expect(sinDato.details.join('|')).toContain('Qué hacer');
    const sinRele = buildSyncOverview(base({ drive: drive({ relayActive: true }), relay: null })).channels[1];
    expect(sinRele.details.join('|')).toContain(NOT_AVAILABLE);
  });

  it('Inventario: seq no disponible, sin publicar → ámbar, error → rojo', () => {
    const ok = buildSyncOverview(base()).inventory;
    expect(ok.light).toBe('green');
    expect(ok.details.join('|')).toContain('snapshot_seq');
    expect(ok.details.join('|')).toContain(NOT_AVAILABLE);
    expect(buildSyncOverview(base({ inventory: { products: 3, generatedOn: '2026-12-23', skippedWithoutBarcode: 0, snapshotSeq: 99 } })).inventory.details.join('|')).toContain('99');
    expect(buildSyncOverview(base({ drive: drive({ lastPublishAt: null }) })).inventory.light).toBe('amber');
    expect(buildSyncOverview(base({ drive: drive({ lastPublishError: 'x' }) })).inventory.light).toBe('red');
    expect(buildSyncOverview(base({ inventory: { products: 3, generatedOn: null, skippedWithoutBarcode: 4 } })).inventory.light).toBe('amber');
    expect(buildSyncOverview(base({ inventory: null })).inventory.details[0]).toContain(NOT_AVAILABLE);
    expect(buildSyncOverview(base({ drive: null })).inventory.light).toBe('grey');
  });

  it('Vendedor: pendientes, resultados y ediciones llevan a su pantalla', () => {
    const view = buildSyncOverview(base({
      pendingSales: [{ deviceId: 'D1', exportId: 'E1', workerName: 'Ana', retryable: true }, { deviceId: 'D1', exportId: 'E1', workerName: 'Ana', retryable: true }],
      deliveryRejections: [{ workerId: 'V001' }], openEdits: [{ workerId: 'V001' }, { workerId: 'V999' }],
    }));
    const row = view.workers[0];
    expect(row.light).toBe('amber');
    expect(row.summary).toBe('2 ventas por resolver · 1 resultado de entrega por resolver · 1 edición por decidir');
    expect(row.goTo?.section).toBe('pending');
    expect(view.headline).toBe('1 cosa por revisar.');
  });

  it('Vendedor: rechazo definitivo → rojo; solo ediciones → pantalla de ediciones', () => {
    expect(buildSyncOverview(base({ pendingSales: [{ deviceId: 'D1', exportId: 'E2', workerName: 'Ana', retryable: false }] })).workers[0].light).toBe('red');
    const edits = buildSyncOverview(base({ openEdits: [{ workerId: 'V001' }] })).workers[0];
    expect(edits.goTo?.section).toBe('saleEdits');
  });

  it('Vendedor: sin jornadas o con varios días sin enviar → ámbar; pendientes se asignan por nombre sin dispositivo', () => {
    expect(buildSyncOverview(base({ workdays: [] })).workers[0].summary).toContain('Sin jornadas');
    expect(buildSyncOverview(base({ workdays: [] })).workers[0].light).toBe('amber');
    const old = buildSyncOverview(base({ today: '2026-12-29' })).workers[0];
    expect(old.light).toBe('amber');
    expect(old.details.join('|')).toContain('sin jornada');
    const byName = buildSyncOverview(base({ workdays: [], pendingSales: [{ deviceId: 'Z', exportId: 'E', workerName: 'Ana', retryable: true }] })).workers[0];
    expect(byName.summary).toContain('1 venta por resolver');
  });

  it('Vendedor: si no se pudo leer algo, no dice «Al día» y explica qué falta', () => {
    const [row] = buildSyncOverview(base({ unread: ['ventas por resolver'] })).workers;
    expect(row.light).toBe('amber');
    expect(row.summary).toBe('No se pudo comprobar si tiene algo pendiente.');
    expect(row.details.join(' ')).toContain('No se pudo leer: ventas por resolver');
    expect(buildSyncOverview(base()).workers[0].summary).toBe('Al día.');
  });

  it('Titular cuenta filas con problema', () => {
    const view = buildSyncOverview(base({ drive: drive({ lastError: 'x' }), workers: [{ id: 'V001', name: 'Ana' }, { id: 'V002', name: 'Beto' }] }));
    expect(view.light).toBe('red');
    // Drive rojo + Beto sin jornadas (ámbar)
    expect(view.issueCount).toBe(2);
    expect(view.headline).toBe('2 cosas por revisar.');
  });

  it('Sin nada que evaluar → gris', () => {
    const view = buildSyncOverview(base({ drive: null, inventory: null, workers: [] }));
    expect(view.light).toBe('grey');
    expect(view.headline).toMatch(/Sin datos/);
  });
});

describe('capabilityRows', () => {
  it('desconocidas si no se pudieron leer', () => {
    expect(capabilityRows(null).every(row => row.state === 'unknown')).toBe(true);
  });
  it('solo el 1 enciende', () => {
    const rows = capabilityRows({ fiados: 1, saleEdits: 0, regret: 1 });
    expect(rows.find(r => r.key === 'fiados')?.state).toBe('on');
    expect(rows.find(r => r.key === 'saleEdits')?.state).toBe('off');
    expect(rows.find(r => r.key === 'returnAttribution')?.state).toBe('off');
  });
});

describe('ADM-11 · publicationInfo', () => {
  const local = (iso: string) => {
    const d = new Date(iso);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  };
  it('«Publicado HH:MM:SS · seq N» con la hora local y deja «aplicado por» sin dato', () => {
    const iso = '2026-12-23T16:00:15.000Z';
    const info = buildSyncOverview(base({
      drive: drive({ lastPublishAt: iso }),
      inventory: { products: 3, generatedOn: null, skippedWithoutBarcode: 0, snapshotSeq: 42 },
    })).publication;
    expect(info.line).toBe(`Publicado ${local(iso)} · seq 42`);
    expect(info.applied).toContain('sin dato');
    expect(info.applied).not.toMatch(/\d\/\d/);
  });
  it('sin seq usa «—»; sin hora o con hora inválida no hay línea', () => {
    const iso = '2026-12-23T16:00:15.000Z';
    expect(buildSyncOverview(base({ drive: drive({ lastPublishAt: iso }) })).publication.line).toMatch(/ · seq —$/);
    expect(buildSyncOverview(base({ drive: drive({ lastPublishAt: null }) })).publication.line).toBeNull();
    expect(buildSyncOverview(base({ drive: drive({ lastPublishAt: 'no-es-fecha' }) })).publication.line).toBeNull();
    expect(buildSyncOverview(base({ drive: null })).publication.line).toBeNull();
  });
});
