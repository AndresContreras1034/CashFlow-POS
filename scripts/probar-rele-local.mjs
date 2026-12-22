// Prueba de integración de las INVITACIONES del relé (contrato 1.2) contra un servidor LOCAL.
//
//   node scripts/probar-rele-local.mjs                       arranca el relé local (rama cloudflare-1-2) y prueba
//   RELE_DIR=<carpeta de rele-render> node scripts/probar-rele-local.mjs
//   RELE_LOCAL_URL=http://127.0.0.1:8099 RELE_LOCAL_BOOT=<código> node scripts/probar-rele-local.mjs
//                                                           usa un servidor local que ya está corriendo
//
// Flujo: crear invitación → el celular se vincula solo con el código CFP1.… → su jornada se importa sin
// «Aceptar» → revocar la invitación → el celular vinculado sigue activo. Corre la prueba de Rust
// `invitacion_contra_el_servidor_real` con una base PostgreSQL desechable (probar-bd.mjs).
//
// SEGURIDAD: solo acepta http://127.0.0.1 o http://localhost. NUNCA apunta a producción.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const aqui = dirname(fileURLToPath(import.meta.url));
const local = (url) => /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url);

let url = process.env.RELE_LOCAL_URL;
let boot = process.env.RELE_LOCAL_BOOT;
let servidor = null;

if (url && !local(url)) {
  console.error("RELE_LOCAL_URL debe ser http://127.0.0.1:<puerto> o http://localhost:<puerto>. No se prueba contra internet.");
  process.exit(2);
}

if (!url) {
  const dir = resolve(process.env.RELE_DIR ?? join(aqui, "..", "..", "rele-render"));
  if (!existsSync(join(dir, "src", "server.ts"))) {
    console.error(`No encuentro ${join(dir, "src", "server.ts")}. Indica RELE_DIR (rama cloudflare-1-2 de rele-render).`);
    process.exit(2);
  }
  const port = process.env.RELE_PORT ?? "8099";
  boot = randomBytes(24).toString("hex");
  url = `http://127.0.0.1:${port}`;
  servidor = spawn(process.execPath, ["src/server.ts"], {
    cwd: dir,
    env: { ...process.env, PORT: port, OFFICE_BOOTSTRAP_CODE: boot },
    stdio: "ignore",
  });
  // Espera a que responda.
  let listo = false;
  for (let i = 0; i < 60 && !listo; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      listo = (await fetch(`${url}/healthz`)).ok;
    } catch {
      /* todavía no */
    }
  }
  if (!listo) {
    servidor.kill();
    console.error("El servidor local del relé no arrancó.");
    process.exit(3);
  }
}

const resultado = spawnSync(
  process.execPath,
  [join(aqui, "probar-bd.mjs"), "--lib", "invitacion_contra_el_servidor_real", "--", "--ignored", "--nocapture"],
  { stdio: "inherit", env: { ...process.env, RELE_LOCAL_URL: url, RELE_LOCAL_BOOT: boot } },
);
servidor?.kill();
process.exit(resultado.status ?? 1);
