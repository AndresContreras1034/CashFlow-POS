#!/usr/bin/env node
// Descarga los binarios oficiales de PostgreSQL para Windows (EDB), verifica
// su huella y deja en src-tauri/pgsql/ solo lo que necesita la "base
// incluida": el servidor, initdb, pg_ctl, pg_dump, pg_restore, psql y sus
// bibliotecas. El instalador los empaqueta como recursos (tauri.conf.json).
//
//   node scripts/fetch-postgres.mjs                 descarga y extrae
//   node scripts/fetch-postgres.mjs --zip <archivo> usa un zip ya descargado
//
// Para cambiar de versión: actualiza VERSION y SHA256 (sha256sum del zip).
// Cambiar de versión MAYOR (18 -> 19) exige migrar los datos de las tiendas:
// ver docs/BASE_INCLUIDA.md.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';

const VERSION = '18.7-1';
const SHA256 = 'ead0bbc27fb678fa24dcf86b738981323042abd073c744103bf7f3aed23f9a33';
const URL = `https://get.enterprisedb.com/postgresql/postgresql-${VERSION}-windows-x64-binaries.zip`;

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'src-tauri', 'pgsql');

// Ejecutables que usa la app. El resto (pgAdmin, StackBuilder, ecpg…) sobra.
const EXECUTABLES = new Set([
  'postgres.exe', 'pg_ctl.exe', 'initdb.exe', 'pg_dump.exe', 'pg_restore.exe',
  'psql.exe', 'pg_isready.exe',
]);
// Bibliotecas de la interfaz gráfica de StackBuilder/pgAdmin.
const GUI_DLL = /^wx/i;

async function sha256(file) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

async function download(destination) {
  console.log(`Descargando ${URL}`);
  const response = await fetch(URL);
  if (!response.ok) throw new Error(`Descarga fallida: HTTP ${response.status}`);
  await pipeline(response.body, createWriteStream(destination));
}

function sizeOf(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    total += entry.isDirectory() ? sizeOf(path) : statSync(path).size;
  }
  return total;
}

function prune(dir, keep) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (!keep(entry)) rmSync(path, { recursive: true, force: true });
  }
}

async function main() {
  const zipArg = process.argv.indexOf('--zip');
  let zip = zipArg > 0 ? process.argv[zipArg + 1] : null;
  if (!zip) {
    zip = join(tmpdir(), `postgresql-${VERSION}.zip`);
    if (!existsSync(zip) || (await sha256(zip)) !== SHA256) await download(zip);
  }
  const actual = await sha256(zip);
  if (actual !== SHA256) {
    throw new Error(`La huella del zip no coincide.\n  esperada: ${SHA256}\n  obtenida: ${actual}`);
  }

  const staging = join(tmpdir(), `cashflow-pgsql-${process.pid}`);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  // tar de Windows 10+ (bsdtar) abre zip. Solo se extrae lo necesario.
  // En Windows, el tar del sistema (bsdtar): el de Git Bash no abre zip y
  // confunde "C:" con un servidor remoto.
  const tar = process.platform === 'win32'
    ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
    : 'tar';
  execFileSync(tar, ['-xf', zip, '-C', staging, 'pgsql/bin', 'pgsql/lib', 'pgsql/share', 'pgsql/server_license.txt'], { stdio: 'inherit' });
  const pgsql = join(staging, 'pgsql');

  prune(join(pgsql, 'bin'), entry =>
    entry.isFile() && (EXECUTABLES.has(entry.name.toLowerCase())
      || (entry.name.toLowerCase().endsWith('.dll') && !GUI_DLL.test(entry.name))));
  prune(join(pgsql, 'lib'), entry => entry.isFile() && entry.name.toLowerCase().endsWith('.dll'));
  // Traducciones de los mensajes del servidor: solo español.
  prune(join(pgsql, 'share', 'locale'), entry => entry.name === 'es');

  // Se reemplaza la carpeta entera menos el LEEME versionado.
  for (const entry of existsSync(target) ? readdirSync(target) : []) {
    if (entry !== 'LEEME.md') rmSync(join(target, entry), { recursive: true, force: true });
  }
  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(pgsql)) {
    cpSync(join(pgsql, entry), join(target, entry), { recursive: true });
  }
  // EDB no trae el runtime de Visual C++: en un Windows recién instalado PostgreSQL no arrancaría.
  if (process.platform === 'win32') {
    for (const dll of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']) {
      cpSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', dll), join(target, 'bin', dll));
    }
  }
  writeFileSync(join(target, 'VERSION'), `${VERSION}\n`);
  rmSync(staging, { recursive: true, force: true });

  console.log(`PostgreSQL ${VERSION} listo en src-tauri/pgsql (${(sizeOf(target) / 1e6).toFixed(1)} MB).`);
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
