#!/usr/bin/env node
// Publica una actualización del PC desde este equipo, sin GitHub Actions.
//   node scripts/publicar-local.mjs             -> solo compila y firma
//   node scripts/publicar-local.mjs --publicar  -> además la sube al canal `rutas-pc-estable`
// La llave privada está fuera del repositorio; guarda dos copias: sin ella no hay más actualizaciones automáticas.
// Sube antes la versión en package.json, tauri.conf.json y Cargo.toml: una tienda solo toma versiones mayores.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const keyPath = join(homedir(), '.tauri', 'cashflow-pos-updater.key');
if (!existsSync(keyPath)) throw new Error(`No está la llave ${keyPath}: recupérala de tu copia.`);
const run = (command, args, env = {}) =>
  execFileSync(command, args, { cwd: root, stdio: 'inherit', shell: true, env: { ...process.env, ...env } });

const out = join(root, 'src-tauri', 'target', 'publicar');
mkdirSync(out, { recursive: true });
// La actualización no lleva WebView2 dentro (300 MB): el equipo que actualiza ya lo tiene.
const override = join(out, 'tauri.actualizacion.json');
writeFileSync(override, JSON.stringify({ bundle: { windows: { webviewInstallMode: { type: 'downloadBootstrapper' } } } }));
run('npx', ['tauri', 'build', '--bundles', 'nsis', '--config', `"${override}"`], {
  TAURI_SIGNING_PRIVATE_KEY: readFileSync(keyPath, 'utf8'),
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '',
});

const built = join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis', `CashFlow POS_${version}_x64-setup.exe`);
const installer = join(out, `CashFlow-PC-${version}.exe`);
copyFileSync(built, installer);
const latest = join(out, 'latest.json');
writeFileSync(latest, JSON.stringify({
  version,
  pub_date: new Date().toISOString(),
  platforms: {
    'windows-x86_64': {
      signature: readFileSync(`${built}.sig`, 'utf8'),
      url: `https://github.com/AndresContreras1034/CashFlow-POS/releases/download/rutas-pc-estable/CashFlow-PC-${version}.exe`,
    },
  },
}, null, 2));
console.log(`Listo y firmado: ${installer}`);

if (process.argv.includes('--publicar')) {
  try { execFileSync('gh', ['release', 'view', 'rutas-pc-estable'], { cwd: root, stdio: 'ignore' }); }
  catch {
    run('gh', ['release', 'create', 'rutas-pc-estable', '--prerelease', '--title', '"Canal estable: PC"',
      '--notes', '"No borrar: las instalaciones leen de aqui latest.json."']);
  }
  // El instalador primero: latest.json nunca apunta a un archivo que aún no está.
  run('gh', ['release', 'upload', 'rutas-pc-estable', `"${installer}"`, '--clobber']);
  run('gh', ['release', 'upload', 'rutas-pc-estable', `"${latest}"`, '--clobber']);
  console.log(`Publicada la versión ${version}.`);
}
