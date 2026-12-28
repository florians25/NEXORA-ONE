import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

const path = (url) => fileURLToPath(new URL(url, import.meta.url));
const api = "http://127.0.0.1:3000";

export default defineConfig(({ command }) => ({
  // Relativ: Das Portal liegt unter /portal/ der Anwendung oder, getrennt betrieben, an der Wurzel seiner eigenen Adresse
  base: command === "build" ? "./" : "/portal/",
  plugins: [react()],
  resolve: {
    alias: [
      // Gemeinsame Bausteine ohne OpenUI5 (Schnittstelle, Passkey, Entwürfe); ihre Sprache kommt aus lib/localization.ts
      { find: /^nexora\/ui\//, replacement: path("../../packages/ui/src/nexora/ui/") },
      { find: "sap/base/i18n/Localization", replacement: path("./src/lib/localization.ts") },
      { find: /^#plex\//, replacement: path("../../node_modules/@ibm/plex-sans/fonts/split/woff2/") },
    ],
  },
  build: { target: "es2022", modulePreload: { polyfill: false }, chunkSizeWarningLimit: 1200 },
  server: { port: 8081, proxy: { "/api": api, "/odata": api } },
}));
