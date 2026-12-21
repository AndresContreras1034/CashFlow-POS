// Ejecuta las pruebas de Rust contra un PostgreSQL desechable.
//
//   node scripts/probar-bd.mjs                        todas las pruebas
//   node scripts/probar-bd.mjs --test sales_integration   lo que se pase a cargo test
//
// Crea un servidor temporal (initdb) en 127.0.0.1, en un puerto libre y con una
// contraseña aleatoria, y lo borra al terminar. No usa la base real, su
// contraseña ni el servicio de PostgreSQL: `DATABASE_URL` del entorno tiene
// prioridad sobre `src-tauri/.env`. APPDATA y LOCALAPPDATA también apuntan a la
// carpeta temporal para que las pruebas no escriban en las de la app.
//
// Binarios: `PG_BIN`, o la versión más nueva de `Program Files\PostgreSQL`.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const exe = process.platform === "win32" ? ".exe" : "";

function findPgBin() {
  if (process.env.PG_BIN) return process.env.PG_BIN;
  const base =
    process.platform === "win32"
      ? join(process.env.ProgramFiles ?? "C:\\Program Files", "PostgreSQL")
      : "/usr/lib/postgresql";
  if (!existsSync(base)) return null;
  const version = readdirSync(base)
    .filter((name) => existsSync(join(base, name, "bin", `initdb${exe}`)))
    .sort((a, b) => Number(b) - Number(a))[0];
  return version ? join(base, version, "bin") : null;
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const bin = findPgBin();
if (!bin) {
  console.error("No se encontró PostgreSQL. Indica la carpeta de sus binarios en PG_BIN.");
  process.exit(1);
}
const tool = (name) => join(bin, name + exe);

const work = mkdtempSync(join(tmpdir(), "cashflow-pg-"));
const data = join(work, "data");
const password = randomBytes(18).toString("hex");
const passwordFile = join(work, "pw");
let started = false;
let status = 1;

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function stop() {
  if (started) {
    spawnSync(tool("pg_ctl"), ["-D", data, "-m", "immediate", "-w", "stop"], { stdio: "ignore" });
    started = false;
  }
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}

// Con Ctrl+C también se detiene el servidor temporal.
process.on("SIGINT", () => {
  stop();
  process.exit(130);
});

try {
  writeFileSync(passwordFile, password);
  if (
    run(tool("initdb"), [
      "-D", data, "-U", "postgres", "-E", "UTF8", "--locale=C",
      "--auth=scram-sha-256", `--pwfile=${passwordFile}`,
    ], { stdio: "ignore" }) !== 0
  ) {
    throw new Error("initdb falló");
  }
  rmSync(passwordFile);

  const port = await freePort();
  const log = join(work, "postgres.log");
  const settings = `-p ${port} -c listen_addresses=127.0.0.1 -c max_connections=300 -c fsync=off`;
  // Sin heredar la salida: en Windows el servidor la dejaría abierta.
  if (run(tool("pg_ctl"), ["-D", data, "-l", log, "-o", settings, "-w", "start"], { stdio: "ignore" }) !== 0) {
    throw new Error("No arrancó el PostgreSQL temporal");
  }
  started = true;
  console.log(`PostgreSQL temporal en 127.0.0.1:${port} (${bin})`);

  const appData = join(work, "appdata");
  mkdirSync(appData);
  status = run("cargo", ["test", ...process.argv.slice(2)], {
    cwd: fileURLToPath(new URL("../src-tauri", import.meta.url)),
    env: {
      ...process.env,
      DATABASE_URL: `postgres://postgres:${password}@127.0.0.1:${port}/postgres`,
      SQLX_OFFLINE: "true",
      APPDATA: appData,
      LOCALAPPDATA: appData,
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    },
  });
} catch (error) {
  console.error(error.message);
} finally {
  stop();
}
process.exit(status);
