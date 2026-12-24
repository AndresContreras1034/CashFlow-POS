import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    // La suite corre junto a compilaciones de Rust: con la máquina cargada, 5 s por prueba se queda corto
    // (pruebas lentas por carga, no por lógica). 20 s evita falsos rojos sin esconder cuelgues reales.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
  server: {
    port: 5173,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});