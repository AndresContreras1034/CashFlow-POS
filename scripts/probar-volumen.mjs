// Prueba de volumen (E7): 3 vendedores × 3 años ≈ 156.000 ventas. A mano, no en la CI.
//
//   node scripts/probar-volumen.mjs        escala completa (100 %)
//   node scripts/probar-volumen.mjs 3      3 % de la escala (humo)
//
// Usa el PostgreSQL desechable de `probar-bd.mjs` (se borra solo). Imprime líneas
// `SIEMBRA |`, `PERF |` y `PLAN |`; guarda la salida con `> salida.txt 2>&1`.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const escala = process.argv[2] ?? "100";
const probar = fileURLToPath(new URL("./probar-bd.mjs", import.meta.url));
const result = spawnSync(
  process.execPath,
  [probar, "--test", "volumen_rendimiento", "--", "--ignored", "--nocapture"],
  { stdio: "inherit", env: { ...process.env, CF_VOL_ESCALA: escala } },
);
process.exit(result.status ?? 1);
