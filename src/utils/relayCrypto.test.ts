import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, hkdfSync, randomBytes as nodeRandom } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  b64uDecode, b64uEncode, chacha20Poly1305Open, chacha20Poly1305Seal, openEnvelope, sealEnvelope, utf8, x25519, x25519PublicKey, toHex,
} from './relayCrypto';
import { RELAY_DIR, seedFromB64u } from '../test/relayServer';

const vectors = RELAY_DIR ? JSON.parse(readFileSync(resolve(RELAY_DIR, 'docs', 'vectors.json'), 'utf8')) : null;
const X_PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const X_SPKI = Buffer.from('302a300506032b656e032100', 'hex');

describe('base64url', () => {
  it('ida y vuelta sin relleno', () => {
    for (const length of [0, 1, 2, 3, 4, 31, 32, 64]) {
      const bytes = new Uint8Array(nodeRandom(length));
      const text = b64uEncode(bytes);
      expect(text).toBe(Buffer.from(bytes).toString('base64url'));
      expect(Array.from(b64uDecode(text))).toEqual(Array.from(bytes));
    }
    expect(() => b64uDecode('abc=')).toThrow();
  });
});

describe('X25519 y ChaCha20-Poly1305 contra node:crypto', () => {
  it('X25519 da lo mismo que node:crypto', () => {
    for (let i = 0; i < 4; i++) {
      const a = new Uint8Array(nodeRandom(32));
      const b = new Uint8Array(nodeRandom(32));
      const pubB = x25519PublicKey(b);
      const nodePub = createPublicKey({ key: Buffer.concat([X_SPKI, pubB]), format: 'der', type: 'spki' });
      const nodeKey = createPrivateKey({ key: Buffer.concat([X_PKCS8, a]), format: 'der', type: 'pkcs8' });
      expect(toHex(x25519(a, pubB))).toBe(diffieHellman({ privateKey: nodeKey, publicKey: nodePub }).toString('hex'));
    }
  });

  it('RFC 7748 §6.1: Alice y Bob llegan al mismo secreto', () => {
    const alice = Buffer.from('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a', 'hex');
    const bob = Buffer.from('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb', 'hex');
    const shared = '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742';
    expect(toHex(x25519(alice, x25519PublicKey(bob)))).toBe(shared);
    expect(toHex(x25519(bob, x25519PublicKey(alice)))).toBe(shared);
  });

  it('ChaCha20-Poly1305 coincide con node:crypto en varios tamaños y se abre al revés', () => {
    for (const size of [0, 1, 15, 16, 17, 63, 64, 65, 1000]) {
      const key = nodeRandom(32); const nonce = nodeRandom(12); const aad = nodeRandom(7); const plain = nodeRandom(size);
      const cipher = createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
      cipher.setAAD(aad);
      const expected = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
      const sealed = chacha20Poly1305Seal(key, nonce, aad, plain);
      expect(Buffer.from(sealed).toString('hex')).toBe(expected.toString('hex'));
      expect(Buffer.from(chacha20Poly1305Open(key, nonce, aad, sealed)).toString('hex')).toBe(plain.toString('hex'));
      if (size > 0) {
        const bad = sealed.slice(); bad[0] ^= 1;
        expect(() => chacha20Poly1305Open(key, nonce, aad, bad)).toThrow();
      }
    }
  });

  it('un mensaje de 1 MiB se cifra en un tiempo razonable', () => {
    const started = Date.now();
    chacha20Poly1305Seal(nodeRandom(32), nodeRandom(12), new Uint8Array(0), new Uint8Array(1_048_576));
    expect(Date.now() - started).toBeLessThan(15_000);
  });
});

describe.skipIf(!vectors)('sobre del contrato (vectors.json)', () => {
  const env = vectors?.envelope;
  const office = vectors?.keys.office;
  const officePublic = () => b64uDecode(office.enc_public_key_b64url);

  it('reproduce el sobre del vector byte a byte', async () => {
    expect(b64uEncode(x25519PublicKey(seedFromB64u(office.x25519_seed_b64url)))).toBe(office.enc_public_key_b64url);
    const json = await sealEnvelope({
      recipientPublic: officePublic(), kid: env.kid, kind: env.kind, exportId: env.export_id, plaintext: utf8(env.plaintext_utf8),
      ephemeralSeed: seedFromB64u(env.ephemeral_seed_b64url), nonce: b64uDecode(env.nonce_b64url),
    });
    expect(json).toBe(env.envelope_json);
  });

  it('el PC (semilla office) lo abre; cambiar kid, kind o export_id lo rechaza', async () => {
    const seed = seedFromB64u(office.x25519_seed_b64url);
    const plain = await openEnvelope(env.envelope_json, seed, { kid: env.kid, kind: env.kind, exportId: env.export_id });
    expect(new TextDecoder().decode(plain)).toBe(env.plaintext_utf8);
    await expect(openEnvelope(env.envelope_json, seed, { kid: env.kid, kind: 'config', exportId: env.export_id })).rejects.toThrow();
    await expect(openEnvelope(env.envelope_json, seed, { kid: env.kid, kind: env.kind, exportId: `${env.export_id}x` })).rejects.toThrow();
    await expect(openEnvelope(env.envelope_json, seed, { kid: `0${env.kid.slice(1)}`, kind: env.kind, exportId: env.export_id })).rejects.toThrow();
  });

  it('un sobre aleatorio lo abre node:crypto con HKDF y ChaCha20 independientes', async () => {
    const seed = seedFromB64u(office.x25519_seed_b64url);
    const body = await sealEnvelope({ recipientPublic: officePublic(), kid: env.kid, kind: 'workday', exportId: 'wd-1', plaintext: utf8('hola ñ') });
    const e = JSON.parse(body);
    const shared = diffieHellman({
      privateKey: createPrivateKey({ key: Buffer.concat([X_PKCS8, seed]), format: 'der', type: 'pkcs8' }),
      publicKey: createPublicKey({ key: Buffer.concat([X_SPKI, b64uDecode(e.epk)]), format: 'der', type: 'spki' }),
    });
    const salt = Buffer.concat([b64uDecode(e.epk), officePublic()]);
    const key = Buffer.from(hkdfSync('sha256', shared, salt, 'rele-envelope-v1', 32));
    const ct = Buffer.from(b64uDecode(e.ct));
    const decipher = createDecipheriv('chacha20-poly1305', key, b64uDecode(e.nonce), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(`RELE-ENV1|${env.kid}|workday|wd-1`));
    decipher.setAuthTag(ct.subarray(ct.length - 16));
    expect(Buffer.concat([decipher.update(ct.subarray(0, ct.length - 16)), decipher.final()]).toString()).toBe('hola ñ');
  });
});
