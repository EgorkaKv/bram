import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

const daemon = `http://127.0.0.1:${process.env.BRAM_PORT ?? 4317}`;

export default defineConfig({
  plugins: [solid()],
  // Tauri ждёт фиксированный порт и сам показывает ошибки.
  clearScreen: false,
  server: {
    // Второй экземпляр для разработки рядом со стабильным: BRAM_UI_PORT=5174 (docs/dev-setup.md).
    port: Number(process.env.BRAM_UI_PORT ?? 5173),
    strictPort: true,
    proxy: {
      "/api": daemon,
      "/ws": { target: daemon, ws: true },
      // Удалённые хосты через демон ПК: /h/<hostId>/api/*, /h/<hostId>/ws.
      "^/h/": { target: daemon, ws: true },
    },
  },
  build: {
    target: "es2022",
  },
});
