/**
 * Archivo de respaldo del celular: texto comprimido con gzip, una fila por
 * línea, para escribirlo y leerlo por partes sin tenerlo entero en memoria.
 *
 *   {"type":"mobile_backup","format":2,"schema_version":3,"generated_at":…}
 *   {"t":"sales","r":{…}}
 *   {"end":{"sales":1,…}}      ← sin esta línea, el archivo se cortó
 *
 * Los respaldos anteriores eran un solo JSON y se siguen restaurando.
 */

export interface BackupHeader {
  type: 'mobile_backup';
  schema_version: number;
  generated_at: string;
  worker_id?: string;
}

export type BackupRow = [table: string, row: Record<string, unknown>];

export interface BackupSource {
  header: BackupHeader;
  /** Se puede recorrer varias veces; falla si el archivo está dañado o incompleto. */
  rows: () => AsyncIterable<BackupRow>;
}

const FORMAT = 2;
const PART = 64 * 1024;

const incomplete = () =>
  new Error('El respaldo está incompleto o dañado (¿se cortó al copiarlo?). Usa otro respaldo.');
const notBackup = () => new Error('El archivo no es un respaldo del celular de CashFlow.');

export function encodeBackup(
  header: BackupHeader,
  rows: AsyncIterable<BackupRow>,
): ReadableStream<Uint8Array> {
  async function* text() {
    const counts: Record<string, number> = {};
    let part = `${JSON.stringify({ ...header, format: FORMAT })}\n`;
    for await (const [table, row] of rows) {
      counts[table] = (counts[table] ?? 0) + 1;
      part += `${JSON.stringify({ t: table, r: row })}\n`;
      if (part.length >= PART) {
        yield part;
        part = '';
      }
    }
    yield `${part}${JSON.stringify({ end: counts })}\n`;
  }
  const source = text();
  const encoder = new TextEncoder();
  const plain = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await source.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(value));
    },
    async cancel() {
      await source.return(undefined);
    },
  });
  return plain.pipeThrough(new CompressionStream('gzip') as ReadableWritablePair<Uint8Array, Uint8Array>);
}

/** Entrega el contenido en partes de `size` bytes (menos la última). */
export async function writeParts(
  stream: ReadableStream<Uint8Array>,
  write: (bytes: Uint8Array) => Promise<void>,
  size = 512 * 1024,
): Promise<void> {
  const reader = stream.getReader();
  let held: Uint8Array[] = [];
  let length = 0;
  const flush = async () => {
    if (length === 0) return;
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of held) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    held = [];
    length = 0;
    await write(bytes);
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      held.push(value);
      length += value.length;
      if (length >= size) await flush();
    }
    await flush();
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
}

async function* lines(file: Blob): AsyncGenerator<string> {
  const reader = file.stream()
    .pipeThrough(new DecompressionStream('gzip') as ReadableWritablePair<Uint8Array, Uint8Array>)
    .pipeThrough(new TextDecoderStream() as ReadableWritablePair<string, Uint8Array>)
    .getReader();
  let rest = '';
  try {
    for (;;) {
      let chunk: ReadableStreamReadResult<string>;
      try {
        chunk = await reader.read();
      } catch {
        throw incomplete();
      }
      if (chunk.done) break;
      const parts = (rest + chunk.value).split('\n');
      rest = parts.pop() ?? '';
      yield* parts;
    }
    if (rest) yield rest;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

const parse = (line: string): Record<string, unknown> => {
  try {
    const value = JSON.parse(line) as unknown;
    if (value && typeof value === 'object') return value as Record<string, unknown>;
  } catch { /* se informa abajo */ }
  throw incomplete();
};

async function* compressedRows(file: Blob): AsyncGenerator<BackupRow> {
  const counts: Record<string, number> = {};
  let header = true;
  let ended = false;
  for await (const line of lines(file)) {
    if (ended) throw incomplete();
    if (header) {
      header = false;
      continue;
    }
    const value = parse(line);
    if (value.end) {
      const expected = value.end as Record<string, number>;
      const tables = new Set([...Object.keys(expected), ...Object.keys(counts)]);
      if ([...tables].some(table => expected[table] !== counts[table])) throw incomplete();
      ended = true;
      continue;
    }
    const table = value.t;
    if (typeof table !== 'string' || !value.r || typeof value.r !== 'object') throw incomplete();
    counts[table] = (counts[table] ?? 0) + 1;
    yield [table, value.r as Record<string, unknown>];
  }
  if (!ended) throw incomplete();
}

/**
 * Abre un respaldo. El comprimido se lee por partes; el anterior (un solo JSON)
 * se entrega ya leído en `legacy`.
 */
export async function openBackupFile(file: Blob): Promise<BackupSource | { legacy: unknown }> {
  if (file.size === 0) throw new Error('El archivo llegó vacío (0 bytes). Elige otro respaldo.');
  const start = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  if (start[0] !== 0x1f || start[1] !== 0x8b) {
    try {
      return { legacy: JSON.parse(await file.text()) as unknown };
    } catch {
      throw notBackup();
    }
  }
  let first: string | undefined;
  for await (const line of lines(file)) {
    first = line;
    break;
  }
  if (first === undefined) throw incomplete();
  const { format, ...header } = parse(first);
  if (header.type !== 'mobile_backup') throw notBackup();
  if (format !== FORMAT) {
    throw new Error('El respaldo es de una versión más nueva de la app. Actualiza la app primero.');
  }
  return { header: header as unknown as BackupHeader, rows: () => compressedRows(file) };
}
