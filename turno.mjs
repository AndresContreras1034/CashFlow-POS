#!/usr/bin/env node
// Guardia de turnos para compartir una máquina modesta entre varios agentes.
//
//   node turno.mjs pesado -- cargo clippy --all-targets -- -D warnings
//   node turno.mjs ligero -- npx vitest run
//   node turno.mjs --estado
//
// "pesado" (camiones): compilar/probar Rust (cargo, clippy, probar-bd). Pasa UNO a la vez.
// "ligero" (coches)  : tsc, vitest, scripts. Pasan hasta 3 a la vez (los camiones no los frenan).
// Cola justa (FIFO por orden de llegada). Un turno cuyo proceso murió se libera solo.
// No cancela ni acorta nada: solo espera su turno y luego ejecuta el comando tal cual.

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '.turnos');
// Por defecto 1 trabajo pesado y 3 ligeros a la vez. En un equipo con más RAM y un disco más rápido se pueden
// subir con las variables de entorno TURNO_CUPO_PESADO y TURNO_CUPO_LIGERO (números enteros ≥ 1).
const cupoDe = (valor, porDefecto) => { const n = Number.parseInt(valor ?? '', 10); return Number.isInteger(n) && n >= 1 ? n : porDefecto; };
const CUPOS = { pesado: cupoDe(process.env.TURNO_CUPO_PESADO, 1), ligero: cupoDe(process.env.TURNO_CUPO_LIGERO, 3) };
const PASO_MS = 2000;

mkdirSync(RAIZ, { recursive: true });

const vivo = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const leer = (ruta) => { try { return JSON.parse(readFileSync(ruta, 'utf8')); } catch { return null; } };

function listar(clase) {
  const dir = join(RAIZ, clase);
  mkdirSync(dir, { recursive: true });
  const todo = readdirSync(dir).map((f) => ({ f, ruta: join(dir, f), d: leer(join(dir, f)) }));
  for (const t of todo) {
    if (!t.d || !vivo(t.d.pid)) { rmSync(t.ruta, { force: true }); t.d = null; } // huérfano
  }
  return todo.filter((t) => t.d).map((t) => ({ ...t.d, f: t.f, ruta: t.ruta }));
}

function estado() {
  for (const clase of Object.keys(CUPOS)) {
    const todos = listar(clase);
    const activos = todos.filter((t) => t.activo);
    const cola = todos.filter((t) => !t.activo).sort((a, b) => a.llegada - b.llegada);
    console.log(`${clase} (cupo ${CUPOS[clase]}): en marcha ${activos.length}, en cola ${cola.length}`);
    for (const a of activos) console.log(`  ▶ ${a.nombre} — ${Math.round((Date.now() - a.inicio) / 60000)} min — ${a.cmd}`);
    for (const c of cola) console.log(`  … ${c.nombre} — espera ${Math.round((Date.now() - c.llegada) / 60000)} min — ${c.cmd}`);
  }
}

const args = process.argv.slice(2);
if (args[0] === '--estado' || args.length === 0) { estado(); process.exit(0); }

const clase = args[0];
const corte = args.indexOf('--');
if (!(clase in CUPOS) || corte < 0 || corte === args.length - 1) {
  console.error('Uso: node turno.mjs <pesado|ligero> -- <comando...>   |   node turno.mjs --estado');
  process.exit(2);
}
const cmd = args.slice(corte + 1);
const nombre = process.env.TURNO_NOMBRE || process.cwd().split(/[\\/]/).slice(-1)[0];
const miId = `${Date.now()}-${process.pid}`;
const miRuta = join(RAIZ, clase, miId);
mkdirSync(join(RAIZ, clase), { recursive: true });
const ficha = { pid: process.pid, nombre, cmd: cmd.join(' ').slice(0, 90), llegada: Date.now(), activo: false };
writeFileSync(miRuta, JSON.stringify(ficha));

const liberar = () => { try { rmSync(miRuta, { force: true }); } catch {} };
process.on('exit', liberar);
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { liberar(); process.exit(130); });

let avisado = -1;
for (;;) {
  const todos = listar(clase);
  const activos = todos.filter((t) => t.activo).length;
  const cola = todos.filter((t) => !t.activo).sort((a, b) => a.llegada - b.llegada || a.f.localeCompare(b.f));
  const posicion = cola.findIndex((t) => t.f === miId);
  if (posicion >= 0 && posicion < CUPOS[clase] - activos) break; // me toca
  if (posicion !== avisado) {
    console.error(`[turno] ${clase}: en cola, posición ${posicion + 1} (${activos} en marcha). Espero mi turno…`);
    avisado = posicion;
  }
  await new Promise((r) => setTimeout(r, PASO_MS));
}

ficha.activo = true; ficha.inicio = Date.now();
writeFileSync(miRuta, JSON.stringify(ficha));
console.error(`[turno] ${clase}: mi turno, ejecuto.`);

const env = { ...process.env };
if (clase === 'pesado') env.CARGO_BUILD_JOBS = env.CARGO_BUILD_JOBS || '6';
// En Windows (cmd.exe) los argumentos con espacios o comillas hay que entrecomillarlos a mano.
const cita = (x) => (/[\s"&|<>^()]/.test(x) ? `"${x.replace(/"/g, '\\"')}"` : x);
const hijo = process.platform === 'win32'
  ? spawn(cmd.map(cita).join(' '), { stdio: 'inherit', shell: true, env })
  : spawn(cmd[0], cmd.slice(1), { stdio: 'inherit', env });
hijo.on('exit', (codigo, senal) => { liberar(); process.exit(codigo ?? (senal ? 1 : 0)); });
hijo.on('error', (e) => { console.error(`[turno] no pude ejecutar: ${e.message}`); liberar(); process.exit(127); });
