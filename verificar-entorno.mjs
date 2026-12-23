// Verifica (SOLO LECTURA) qué tiene este equipo para trabajar en CashFlow POS. No instala, no arranca el emulador,
// no compila nada. Uso:  node verificar-entorno.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';

const run = (cmd, args = []) => {
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', shell: true, timeout: 15000 });
    return `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  } catch { return ''; }
};
const linea = (nombre, valor, ok = true) => console.log(`${ok ? '✔' : '✘'} ${nombre.padEnd(26)} ${valor || '(no encontrado)'}`);
const primera = (t) => t.split(/\r?\n/)[0] ?? '';

console.log('=== Entorno para CashFlow POS (solo lectura) ===\n');
const node = primera(run('node', ['-v']));  linea('Node', node, !!node);
const npm = primera(run('npm', ['-v']));    linea('npm', npm, !!npm);
const git = primera(run('git', ['--version'])); linea('git', git, !!git);
const rustc = primera(run('rustc', ['-V'])); linea('rustc', rustc, !!rustc);
const cargo = primera(run('cargo', ['-V'])); linea('cargo', cargo, !!cargo);
const targets = run('rustup', ['target', 'list', '--installed']);
linea('Rust target Android', targets.includes('aarch64-linux-android') ? 'aarch64-linux-android instalado' : 'FALTA: rustup target add aarch64-linux-android', targets.includes('aarch64-linux-android'));

// PostgreSQL: probar-bd.mjs usa PG_BIN o la versión más nueva de Program Files\PostgreSQL
const pgBase = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PostgreSQL');
let pgs = [];
if (existsSync(pgBase)) pgs = readdirSync(pgBase).filter((n) => existsSync(join(pgBase, n, 'bin', 'initdb.exe')));
linea('PostgreSQL (versiones)', pgs.join(', ') || (process.env.PG_BIN ? `PG_BIN=${process.env.PG_BIN}` : ''), pgs.length > 0 || !!process.env.PG_BIN);
if (pgs.length) {
  const mas = pgs.sort((a, b) => Number(a) - Number(b)).pop();
  linea('  la que usará probar-bd', `${mas}  (${primera(run(`"${join(pgBase, mas, 'bin', 'initdb.exe')}"`, ['--version']))})`);
}

// Java: Gradle de este proyecto NO acepta JDK 25; usar 17 o 21 (el JBR de Android Studio suele ser 21)
const candidatos = [process.env.JAVA_HOME, 'C:\\Program Files\\Android\\Android Studio\\jbr', ...(['C:\\Program Files\\Eclipse Adoptium', 'C:\\Program Files\\Java', 'C:\\Program Files\\Microsoft'].flatMap((b) => existsSync(b) ? readdirSync(b).map((n) => join(b, n)) : []))].filter(Boolean);
const vistos = new Set();
for (const dir of candidatos) {
  const exe = join(dir, 'bin', 'java.exe');
  if (vistos.has(dir) || !existsSync(exe)) continue;
  vistos.add(dir);
  const v = run(`"${exe}"`, ['-version']).split(/\r?\n/)[0];
  const mayor = Number((v.match(/"(\d+)/) ?? [])[1]);
  const bueno = [17, 21].includes(mayor);
  linea(`Java ${dir.split('\\').slice(-2).join('\\')}`, `${v}${bueno ? '  ← usar este para Gradle' : mayor === 25 ? '  ← NO (demasiado nuevo para Gradle)' : ''}`, bueno);
}
if (!vistos.size) linea('Java', '', false);

const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk');
linea('Android SDK', existsSync(sdk) ? sdk : '', existsSync(sdk));
const ndkDir = join(sdk, 'ndk');
linea('Android NDK', existsSync(ndkDir) ? readdirSync(ndkDir).join(', ') : '', existsSync(ndkDir));
console.log('  (NO arrancar el emulador mientras se compila: satura el disco)');

// Máquina
const gb = (b) => (b / 1024 ** 3).toFixed(1);
linea('CPU', `${os.cpus()[0]?.model.trim()} · ${os.cpus().length} hilos`);
linea('RAM', `${gb(os.totalmem())} GB total · ${gb(os.freemem())} GB libres`);
const disco = run('powershell', ['-NoProfile', '-Command', '"Get-PSDrive -PSProvider FileSystem | Where-Object Used | ForEach-Object { \'{0}: libre {1:N0} GB\' -f $_.Name, ($_.Free/1GB) }"']);
console.log(`  Discos:\n    ${disco.split(/\r?\n/).join('\n    ')}`);
const tipo = run('powershell', ['-NoProfile', '-Command', '"Get-PhysicalDisk | ForEach-Object { \'{0} · {1} · {2:N0} GB\' -f $_.FriendlyName, $_.MediaType, ($_.Size/1GB) }"']);
console.log(`  Tipo de disco:\n    ${tipo.split(/\r?\n/).join('\n    ')}`);

// Salud y temperatura de los discos (solo lectura). Un NVMe que se «satura» suele ser calor (thermal throttling),
// caché SLC agotada en discos sin DRAM, o muy poco espacio libre. Conviene ≥ 20-25 % libre y buena ventilación.
const salud = run('powershell', ['-NoProfile', '-Command', '"Get-PhysicalDisk | ForEach-Object { $c = $_ | Get-StorageReliabilityCounter -ErrorAction SilentlyContinue; \'{0} · salud {1} · temp {2} °C (máx {3}) · desgaste {4}% · errores lectura {5}\' -f $_.FriendlyName, $_.HealthStatus, $c.Temperature, $c.TemperatureMax, $c.Wear, $c.ReadErrorsTotal }"']);
console.log(`  Salud/temperatura:\n    ${salud.split(/\r?\n/).join('\n    ')}`);

// Recomendación de cupos del semáforo (turno.mjs)
const ram = os.totalmem() / 1024 ** 3;
const pesado = ram >= 28 ? 2 : 1;
console.log(`\nSugerencia del semáforo: TURNO_CUPO_PESADO=${pesado}  TURNO_CUPO_LIGERO=${ram >= 28 ? 4 : 3}`);
console.log('(el cuello de botella suele ser el disco: pon CARGO_TARGET_DIR en el disco más rápido y vigila la carga)');
