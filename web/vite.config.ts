import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Vite SPA. Em dev, proxya /api -> FastAPI :8000. Em prod, o FastAPI
// serve o dist/ no mesmo host, então a SPA chama /api/* relativo.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8000",
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
