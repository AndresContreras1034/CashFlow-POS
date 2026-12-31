#!/usr/bin/env node
// Compila el APK de actualización y, con --publicar, lo sube al canal público `movil-estable`.
//   node scripts/publicar-movil.mjs             -> solo compila y firma
//   node scripts/publicar-movil.mjs --publicar  -> además lo sube
// Va SIN el código de Drive (VITE_DRIVE_CODE): el repositorio es público y un celular ya configurado lo conserva.
// Firma con la misma llave de depuración de este PC: con otra, Android obligaría a desinstalar (se pierden datos).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const run = (command, args, env = {}) =>
  execFileSync(command, args, { cwd: root, stdio: 'inherit', shell: true, env: { ...process.env, ...env } });

const keystore = join(homedir(), '.android', 'debug.keystore');
if (!existsSync(keystore)) throw new Error(`No está la llave ${keystore}: recupérala de tu copia antes de publicar.`);
const sdk = process.env.ANDROID_HOME;
const tools = join(sdk, 'build-tools', readdirSync(join(sdk, 'build-tools')).sort().at(-1));

run('npx', ['tauri', 'android', 'build', '--apk', '--target', 'aarch64'], { VITE_DRIVE_CODE: '' });

// Comprobación: el código de Drive no puede ir dentro de lo que se publica.
const envFile = join(root, '.env.local');
const code = existsSync(envFile) ? /^VITE_DRIVE_CODE=(.+)$/m.exec(readFileSync(envFile, 'utf8'))?.[1]?.trim() : '';
if (code) {
  const secret = code.replace(/^["']|["']$/g, '').split('#').at(-1);
  const scan = dir => readdirSync(dir).some(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? scan(path) : readFileSync(path, 'utf8').includes(secret);
  });
  if (scan(join(root, 'dist'))) throw new Error('El código de Drive quedó dentro de la compilación. No se publica.');
}

const out = join(root, 'src-tauri', 'target', 'publicar');
mkdirSync(out, { recursive: true });
const unsigned = join(root, 'src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk');
const apk = join(out, `CashFlow-movil-${version}.apk`);
run(`"${join(tools, 'zipalign')}"`, ['-f', '-p', '4', `"${unsigned}"`, `"${apk}"`]);
run(`"${join(tools, 'apksigner.bat')}"`, ['sign', '--ks', `"${keystore}"`, '--ks-pass', 'pass:android', `"${apk}"`]);
console.log(`APK listo: ${apk}`);

if (process.argv.includes('--publicar')) {
  try { execFileSync('gh', ['release', 'view', 'movil-estable'], { cwd: root, stdio: 'ignore' }); }
  catch {
    run('gh', ['release', 'create', 'movil-estable', '--prerelease', '--title', '"Canal estable: celular"',
      '--notes', '"No borrar: el celular busca aqui las versiones nuevas."']);
  }
  run('gh', ['release', 'upload', 'movil-estable', `"${apk}"`, '--clobber']);
  console.log(`Publicada la versión ${version}. Los celulares la verán al abrir la app.`);
}
