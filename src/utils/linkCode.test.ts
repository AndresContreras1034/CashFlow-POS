import { describe, expect, it } from 'vitest';
import { encodeLinkCode, looksLikeLinkCode, parseLinkCode } from './linkCode';
import { b64uEncode, utf8 } from './relayCrypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RELAY_DIR } from '../test/relayServer';

const link = { url: 'https://rele.toonkirby01.workers.dev', code: '7K4MQ9XD', workerName: 'Ana Pérez' };
const code = encodeLinkCode(link);
const payload = (value: unknown) => `CFP1.${b64uEncode(utf8(JSON.stringify(value)))}`;

describe.skipIf(!RELAY_DIR || !existsSync(resolve(RELAY_DIR ?? '', 'docs', 'vectors.json')))('vectores del contrato 1.2 (rele-render/docs/vectors.json)', () => {
  const vectors = (): Array<{ u: string; c: string; w?: string; link_code: string }> =>
    (JSON.parse(readFileSync(resolve(RELAY_DIR ?? '', 'docs', 'vectors.json'), 'utf8')) as { link_codes?: never[] }).link_codes ?? [];

  it('cada código del relé se lee y el que armamos nosotros da la misma cadena', () => {
    const list = vectors();
    if (list.length === 0) return; // el relé de esta rama aún no los publica
    for (const vector of list) {
      const parsed = parseLinkCode(vector.link_code);
      expect(parsed.url).toBe(vector.u);
      expect(parsed.code).toBe(vector.c.replace('-', ''));
      expect(parsed.workerName).toBe(vector.w ?? '');
      expect(encodeLinkCode({ url: vector.u, code: vector.c, workerName: vector.w ?? '' })).toBe(vector.link_code);
    }
  });
});

describe('código de vinculación CFP1', () => {
  it('lo que codifica el PC se lee igual (con tildes)', () => {
    expect(parseLinkCode(code)).toEqual(link);
    expect(parseLinkCode(encodeLinkCode({ ...link, workerName: 'José Ñandú 🍬' })).workerName).toBe('José Ñandú 🍬');
  });

  it('se acepta pegado con espacios, saltos de línea, comillas o texto alrededor', () => {
    expect(parseLinkCode(`  ${code}\n`)).toEqual(link);
    expect(parseLinkCode(`"${code}"`)).toEqual(link);
    expect(parseLinkCode(`“${code}”`)).toEqual(link);
    expect(parseLinkCode(`Hola Ana, tu código es: ${code} gracias!`)).toEqual(link);
    expect(parseLinkCode(`cfp1.${code.slice(5)}`)).toEqual(link);
    // WhatsApp parte el código en varias líneas.
    const wrapped = code.replace(/(.{20})/g, '$1\n');
    expect(parseLinkCode(wrapped)).toEqual(link);
    expect(parseLinkCode(`${code.slice(0, 30)} ${code.slice(30)}`)).toEqual(link);
    expect(parseLinkCode(`${code}\u200B`)).toEqual(link);
  });

  it('acepta base64 con relleno o con + y /', () => {
    const body = Buffer.from(JSON.stringify({ u: link.url, c: '7K4M-Q9XD', w: 'Ana??>>' })).toString('base64');
    expect(parseLinkCode(`CFP1.${body}`)).toMatchObject({ url: link.url, code: '7K4MQ9XD', workerName: 'Ana??>>' });
  });

  it('el código de alta se normaliza (minúsculas, guion, O→0)', () => {
    expect(parseLinkCode(payload({ u: link.url, c: '7k4m-q9xd', w: 'Ana' })).code).toBe('7K4MQ9XD');
    expect(parseLinkCode(payload({ u: link.url, c: 'OOOO-1111', w: 'Ana' })).code).toBe('00001111');
  });

  it('solo https (o el propio equipo para pruebas); dirección con ruta o clave no vale', () => {
    expect(() => parseLinkCode(payload({ u: 'http://rele.onrender.com', c: '7K4MQ9XD', w: 'Ana' }))).toThrow(/https/);
    expect(parseLinkCode(payload({ u: 'http://127.0.0.1:8787', c: '7K4MQ9XD', w: 'Ana' })).url).toBe('http://127.0.0.1:8787');
    expect(() => parseLinkCode(payload({ u: 'https://user:pw@rele.onrender.com', c: '7K4MQ9XD', w: 'Ana' }))).toThrow(/no es segura/);
    expect(() => parseLinkCode(payload({ u: 'ftp://x.com', c: '7K4MQ9XD' }))).toThrow(/no es segura/);
  });

  it('códigos dañados dicen qué hacer y no revientan', () => {
    for (const bad of ['', '   ', 'hola', '7K4M-Q9XD', 'CFP1.', 'CFP1.!!!', `CFP1.${code.slice(5, 25)}`, payload({}), payload({ u: link.url }), payload({ u: 5, c: 'x' }), payload([1, 2]), 'CFP1.bnVsbA']) {
      expect(() => parseLinkCode(bad), JSON.stringify(bad)).toThrow(/código de vinculación|no es segura/);
    }
    expect(looksLikeLinkCode('xx CFP1.abc')).toBe(true);
    expect(looksLikeLinkCode('7K4M-Q9XD')).toBe(false);
  });

  it('el nombre del trabajador es opcional y se limpia', () => {
    expect(parseLinkCode(payload({ u: link.url, c: '7K4MQ9XD' })).workerName).toBe('');
    expect(parseLinkCode(payload({ u: link.url, c: '7K4MQ9XD', w: 'A\nB\t  C' })).workerName).toBe('A B C');
    expect(parseLinkCode(payload({ u: link.url, c: '7K4MQ9XD', w: 'x'.repeat(200) })).workerName).toHaveLength(80);
  });
});
