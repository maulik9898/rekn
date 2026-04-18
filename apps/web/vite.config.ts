import path from "node:path";

import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tailwindcss(), tanstackRouter({}), react()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    port: 3001,
    allowedHosts: ["3001.home.maulik.tech"],
    proxy: {
      "/ds": {
        target: "http://127.0.0.1:4437",
        rewrite: (path) => path.slice(3),
      },
    },
  },
});
