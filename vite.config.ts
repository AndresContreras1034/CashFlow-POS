import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import pkg from "./package.json";
import { containerFallback } from "./scripts/container-fallback.mjs";
import { colorMixFallback } from "./scripts/color-mix-fallback.mjs";

// La versión visible sale del mismo lugar que la del instalador y el
// actualizador (scripts/bump-version.mjs mantiene los tres archivos iguales).
const { version } = pkg;

export default defineConfig({
  plugins: [react()],
  test: {
    // La suite corre junto a compilaciones de Rust: con la máquina cargada, 5 s por prueba se queda corto
    // (fallos por tiempo, no por lógica). 20 s evita falsos rojos sin esconder cuelgues reales.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
  css: { postcss: { plugins: [containerFallback(), colorMixFallback()] } },
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  // Celulares viejos: sin esto el paquete usa sintaxis que un WebView antiguo no entiende (pantalla en blanco).
  build: { target: 'chrome80', cssTarget: 'chrome80' },
  server: {
    port: 5173,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});