import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import pkg from "./package.json";
import { containerFallback } from "./scripts/container-fallback.mjs";
import { colorMixFallback } from "./scripts/color-mix-fallback.mjs";

// La versión visible sale del mismo lugar que la del instalador y el
// actualizador (scripts/bump-version.mjs mantiene los tres archivos iguales).
const { version } = pkg;

export default defineConfig({
  plugins: [react()],
  css: { postcss: { plugins: [containerFallback(), colorMixFallback()] } },
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  server: {
    port: 5173,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});