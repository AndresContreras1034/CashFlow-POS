#!/usr/bin/env node
// Cambia la versión en los tres lugares que la declaran, o comprueba que
// coinciden.
//   node scripts/bump-version.mjs 0.2.0          -> escribe 0.2.0
//   node scripts/bump-version.mjs --check 0.2.0  -> falla si alguna difiere
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const check = args[0] === '--check';
const version = check ? args[1] : args[0];

if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('Uso: node scripts/bump-version.mjs [--check] X.Y.Z');
  process.exit(2);
}

const files = [
  {
    path: 'package.json',
    read: text => JSON.parse(text).version,
    write: text => text.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`),
  },
  {
    path: 'src-tauri/tauri.conf.json',
    read: text => JSON.parse(text).version,
    write: text => text.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`),
  },
  {
    path: 'src-tauri/Cargo.toml',
    read: text => text.match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1],
    write: text => text.replace(/^(\[package\][\s\S]*?^version\s*=\s*")[^"]+(")/m, `$1${version}$2`),
  },
];

let mismatches = 0;
for (const file of files) {
  const full = join(root, file.path);
  const text = readFileSync(full, 'utf8');
  const current = file.read(text);
  if (check) {
    if (current !== version) {
      console.error(`${file.path}: ${current} (se esperaba ${version})`);
      mismatches += 1;
    }
  } else if (current !== version) {
    writeFileSync(full, file.write(text));
    console.log(`${file.path}: ${current} -> ${version}`);
  }
}

if (check && mismatches > 0) {
  console.error('Cambia la versión con: node scripts/bump-version.mjs ' + version);
  process.exit(1);
}
if (check) console.log(`Versión ${version} coherente en ${files.length} archivos.`);
