// Respalda (y restaura) las claves privadas de CashFlow POS en UN archivo
// cifrado con contraseña. Nunca copia las claves a ningún sitio en claro.
//
//   node scripts/respaldar-claves.mjs respaldar <carpeta-destino>
//   node scripts/respaldar-claves.mjs verificar <archivo.cfkeys>
//   node scripts/respaldar-claves.mjs restaurar <archivo.cfkeys> <carpeta-salida>
//
// La contraseña se pide por consola (no se guarda ni se pasa por argumentos).
// Para automatizar/probar: variable de entorno CASHFLOW_KEYS_PASSWORD.
//
// Qué respalda:
//   - Clave privada de licencias:  license-private.pem
//       (%APPDATA%\CashFlowPOS\license-issuer, o ~/.cashflow-pos/license-issuer)
//   - Clave privada del actualizador: ~/.tauri/cashflow-pos-updater.key (+ .pub si existe)
// Se pueden cambiar con CASHFLOW_LICENSE_KEY_DIR y CASHFLOW_UPDATER_KEY.

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
} from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const MAGIC = 'CFKEYS1\n';
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

const licenseDir =
  process.env.CASHFLOW_LICENSE_KEY_DIR ??
  (process.env.APPDATA
    ? path.join(process.env.APPDATA, 'CashFlowPOS', 'license-issuer')
    : path.join(homedir(), '.cashflow-pos', 'license-issuer'));
const updaterKey =
  process.env.CASHFLOW_UPDATER_KEY ?? path.join(homedir(), '.tauri', 'cashflow-pos-updater.key');

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

/** Qué archivos entran en el respaldo: [nombre-en-el-respaldo, ruta, obligatorio]. */
export function sources() {
  return [
    ['license-private.pem', path.join(licenseDir, 'license-private.pem'), true],
    ['cashflow-pos-updater.key', updaterKey, true],
    ['cashflow-pos-updater.key.pub', `${updaterKey}.pub`, false],
    // Con esta se firma el APK: otra distinta obliga a desinstalar el celular (se pierden datos).
    ['android-debug.keystore', path.join(homedir(), '.android', 'debug.keystore'), false],
  ];
}

export function encrypt(entries, password) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(password, salt, 32, SCRYPT);
  const body = Buffer.from(
    JSON.stringify({
      created_at: new Date().toISOString(),
      files: entries.map(({ name, bytes }) => ({
        name,
        sha256: sha256(bytes),
        data: bytes.toString('base64'),
      })),
    }),
  );
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(body), cipher.final()]);
  return Buffer.concat([Buffer.from(MAGIC), salt, iv, cipher.getAuthTag(), encrypted]);
}

export function decrypt(blob, password) {
  const head = Buffer.from(MAGIC);
  if (blob.length < head.length + 44 || !blob.subarray(0, head.length).equals(head)) {
    throw new Error('El archivo no es un respaldo de claves de CashFlow POS.');
  }
  let offset = head.length;
  const salt = blob.subarray(offset, (offset += 16));
  const iv = blob.subarray(offset, (offset += 12));
  const tag = blob.subarray(offset, (offset += 16));
  const key = scryptSync(password, salt, 32, SCRYPT);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  let body;
  try {
    body = Buffer.concat([decipher.update(blob.subarray(offset)), decipher.final()]);
  } catch {
    throw new Error('Contraseña incorrecta o archivo dañado.');
  }
  const parsed = JSON.parse(body.toString('utf8'));
  return parsed.files.map(file => {
    const bytes = Buffer.from(file.data, 'base64');
    if (sha256(bytes) !== file.sha256) throw new Error(`El contenido de ${file.name} no coincide.`);
    return { name: file.name, bytes };
  });
}

async function askPassword(prompt) {
  if (process.env.CASHFLOW_KEYS_PASSWORD) return process.env.CASHFLOW_KEYS_PASSWORD;
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  // Oculta lo que se escribe.
  rl._writeToOutput = text => {
    if (text.startsWith(prompt)) process.stderr.write(text);
  };
  const answer = await new Promise(resolve => rl.question(prompt, resolve));
  rl.close();
  process.stderr.write('\n');
  return answer;
}

async function backup(destination) {
  if (!destination) throw new Error('Indica la carpeta de destino (fuera del repositorio).');
  const entries = [];
  for (const [name, file, required] of sources()) {
    if (!(await exists(file))) {
      if (required) throw new Error(`No se encontró ${file}. No se creó el respaldo.`);
      continue;
    }
    entries.push({ name, bytes: await readFile(file) });
  }

  const password = await askPassword('Contraseña nueva para el respaldo (mín. 12 caracteres): ');
  if (password.length < 12) throw new Error('La contraseña debe tener al menos 12 caracteres.');
  if (!process.env.CASHFLOW_KEYS_PASSWORD) {
    const again = await askPassword('Repite la contraseña: ');
    if (again !== password) throw new Error('Las contraseñas no coinciden.');
  }

  const blob = encrypt(entries, password);
  await mkdir(destination, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 10);
  const target = path.join(path.resolve(destination), `cashflow-claves-${stamp}.cfkeys`);
  await writeFile(target, blob, { mode: 0o600 });

  // Comprobación: se lee de disco, se descifra y se compara con los originales.
  const restored = decrypt(await readFile(target), password);
  for (const entry of entries) {
    const match = restored.find(r => r.name === entry.name);
    if (!match || !match.bytes.equals(entry.bytes)) {
      throw new Error(`La comprobación falló para ${entry.name}; no confíes en este respaldo.`);
    }
  }
  console.log(`Respaldo creado y verificado: ${target}`);
  for (const entry of entries) {
    console.log(`  - ${entry.name}  (sha256 ${sha256(entry.bytes).slice(0, 16)}…)`);
  }
  console.log('\nGuarda el archivo en DOS lugares distintos (p. ej. USB y nube privada).');
  console.log('La contraseña va aparte, en un gestor de contraseñas. Sin ella no se puede abrir.');
}

async function verify(file) {
  if (!file) throw new Error('Indica el archivo .cfkeys.');
  const files = decrypt(await readFile(file), await askPassword('Contraseña del respaldo: '));
  console.log(`Respaldo correcto. Contiene ${files.length} archivo(s):`);
  for (const f of files) console.log(`  - ${f.name}  (sha256 ${sha256(f.bytes).slice(0, 16)}…)`);
}

async function restore(file, outDir) {
  if (!file || !outDir) throw new Error('Uso: restaurar <archivo.cfkeys> <carpeta-salida>');
  const files = decrypt(await readFile(file), await askPassword('Contraseña del respaldo: '));
  await mkdir(outDir, { recursive: true });
  for (const f of files) {
    const target = path.join(path.resolve(outDir), f.name);
    if (await exists(target)) throw new Error(`${target} ya existe; no se sobrescribe.`);
    await writeFile(target, f.bytes, { mode: 0o600 });
    console.log(`Restaurado: ${target}`);
  }
}

const [command, ...args] = process.argv.slice(2);
if (import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, '/')}`).href) {
  const actions = { respaldar: backup, verificar: verify, restaurar: restore };
  if (!actions[command]) {
    console.log('Uso: node scripts/respaldar-claves.mjs <respaldar|verificar|restaurar> ...');
    process.exit(1);
  }
  actions[command](...args).catch(error => {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  });
}
