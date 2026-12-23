// Relé automático: canje único del código que trae la configuración, con capacidad `relayAutoLink`.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_CAPABILITIES, NO_CAPABILITIES, type PcCapabilities } from '../utils/pcCapabilities';
import { encodeLinkCode } from '../utils/linkCode';
import { parseAgenda } from '../utils/agenda';
import { applyAgendaDecisions, type AgendaApplier } from '../db/agendaApply';

const linkFromCode = vi.fn();
let configured = false;
vi.mock('./relaySync.service', () => ({
  linkFromCode: (...a: unknown[]) => linkFromCode(...a),
  relayIsConfigured: () => configured,
}));
const notify = vi.fn();
vi.mock('../utils/notifications', () => ({ notify: (...a: unknown[]) => notify(...a) }));
vi.mock('../utils/actionFeedback', () => ({ playFeedback: vi.fn() }));
const store = new Map<string, string>();
vi.mock('../utils/mobileStorage', () => ({
  readStored: (k: string) => (store.has(k) ? JSON.parse(store.get(k) as string) : null),
  writeStored: (k: string, v: unknown) => { store.set(k, JSON.stringify(v)); return true; },
}));

import { autoLinkRelay, AUTO_LINKED_NOTICE } from './relayAutoLink.service';

const CODE = encodeLinkCode({ url: 'https://rele.example.com', code: '7K4MQ9XD', workerName: 'Ana' });
const relay = { url: 'https://rele.example.com', linkCode: CODE };
const ON: PcCapabilities = { ...ALL_CAPABILITIES, relayAutoLink: true };
const logs: string[] = [];

beforeEach(() => {
  linkFromCode.mockReset(); notify.mockReset(); store.clear(); configured = false; logs.length = 0;
  for (const m of ['log', 'warn', 'error', 'info'] as const) vi.spyOn(console, m).mockImplementation((...a) => { logs.push(a.join(' ')); });
});

describe('autoLinkRelay', () => {
  it('con capacidad y código válido canjea una vez y avisa', async () => {
    linkFromCode.mockResolvedValue({ deviceId: 'd' });
    expect(await autoLinkRelay(relay, ON)).toBe('linked');
    expect(linkFromCode).toHaveBeenCalledTimes(1);
    expect(linkFromCode).toHaveBeenCalledWith(CODE);
    expect(notify).toHaveBeenCalledWith(AUTO_LINKED_NOTICE, 'ok');
    expect(AUTO_LINKED_NOTICE).toBe('Relé conectado automáticamente');
  });

  it('una configuración repetida no canjea de nuevo (ya vinculado o código ya usado)', async () => {
    linkFromCode.mockResolvedValue({ deviceId: 'd' });
    await autoLinkRelay(relay, ON);
    expect(await autoLinkRelay(relay, ON)).toBe('skipped'); // mismo código ya intentado
    configured = true;
    expect(await autoLinkRelay({ ...relay, linkCode: CODE + ' ' }, ON)).toBe('skipped'); // ya vinculado
    expect(linkFromCode).toHaveBeenCalledTimes(1);
  });

  it('sin capacidad (o sin relay) no hace nada', async () => {
    expect(await autoLinkRelay(relay, NO_CAPABILITIES)).toBe('skipped');
    expect(await autoLinkRelay(relay, undefined)).toBe('skipped');
    expect(await autoLinkRelay(undefined, ON)).toBe('skipped');
    expect(linkFromCode).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('código inválido o caducado: no lanza, no alarma y no insiste', async () => {
    linkFromCode.mockRejectedValue(new Error('Ese código de vinculación no es válido.'));
    expect(await autoLinkRelay(relay, ON)).toBe('failed');
    expect(await autoLinkRelay(relay, ON)).toBe('skipped');
    expect(linkFromCode).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
  });

  it('fallo de red: avisa discreto y reintenta con la próxima configuración', async () => {
    linkFromCode.mockRejectedValueOnce(new Error('Sin internet o el relé no responde.')).mockResolvedValueOnce({ deviceId: 'd' });
    expect(await autoLinkRelay(relay, ON)).toBe('retry');
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('se reintentará'), 'warn');
    expect(await autoLinkRelay(relay, ON)).toBe('linked');
    expect(linkFromCode).toHaveBeenCalledTimes(2);
  });

  it('no guarda ni imprime el código en claro', async () => {
    linkFromCode.mockResolvedValue({ deviceId: 'd' });
    await autoLinkRelay(relay, ON);
    const payload = CODE.slice(5);
    expect([...store.values()].join('|')).not.toContain(payload);
    expect(logs.join('|')).not.toContain(payload);
  });
});

describe('configuración con `relay`', () => {
  const base = { version: 1, workerId: 'w1', role: 'seller', updatedAt: '2026-12-23T10:00:00Z', weeks: {} };
  const text = (extra: object) => JSON.stringify({ ...base, ...extra });

  it('se lee `relay.link_code` y la capacidad `relayAutoLink`', () => {
    const { agenda } = parseAgenda(text({ capabilities: { relayAutoLink: 1 }, relay: { url: relay.url, link_code: CODE } }));
    expect(agenda.relay).toEqual(relay);
    expect(agenda.capabilities?.relayAutoLink).toBe(true);
  });

  it('relay roto o sin CFP1 se ignora y el resto de la agenda se aplica', () => {
    for (const bad of [{ url: 'x' }, 'texto', { url: 1, link_code: 2 }, { url: 'https://a', link_code: 'nada' }]) {
      const { agenda } = parseAgenda(text({ relay: bad, capabilities: { fiados: 1 } }));
      expect(agenda.relay).toBeUndefined();
      expect(agenda.capabilities?.fiados).toBe(true);
    }
  });

  it('PC viejo: sin relay ni capacidad, la agenda queda idéntica (sin campo nuevo)', () => {
    const { agenda } = parseAgenda(text({}));
    expect('relay' in agenda).toBe(false);
    expect(agenda.capabilities).toBeUndefined();
  });

  it('el código no viaja con lo que se guarda de la agenda, y el resto sí se aplica', async () => {
    const { agenda } = parseAgenda(text({ capabilities: { relayAutoLink: 1, fiados: 1 }, relay: { url: relay.url, link_code: CODE } }));
    const saveCapabilities = vi.fn().mockResolvedValue(true);
    const database = { saveCapabilities, applyReturnValidations: vi.fn(), applySaleEditDecisions: vi.fn() } as unknown as AgendaApplier;
    const applied = await applyAgendaDecisions(database, agenda);
    expect(JSON.stringify(applied.plain)).not.toContain('CFP1');
    expect('relay' in applied.plain).toBe(false);
    expect(applied.relay).toEqual(relay);
    expect(saveCapabilities).toHaveBeenCalledWith(expect.objectContaining({ fiados: true, relayAutoLink: true }), agenda.updatedAt);
  });
});
