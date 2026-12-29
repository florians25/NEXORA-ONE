import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

const path = (url) => fileURLToPath(new URL(url, import.meta.url));
const api = "http://127.0.0.1:3000";

export default defineConfig(({ command }) => ({
  // Relativ: Die Kasse liegt unter /kasse/ der Anwendung oder, getrennt betrieben, an der Wurzel ihrer eigenen Adresse
  base: command === "build" ? "./" : "/kasse/",
  plugins: [react()],
  resolve: {
    alias: [
      // Grundbausteine (Felder, Fenster, Anmeldung, Meldungen) teilt sich die Kasse mit dem Kundenportal
      { find: /^#portal\//, replacement: path("../portal/src/") },
      { find: /^nexora\/ui\//, replacement: path("../../packages/ui/src/nexora/ui/") },
      { find: "sap/base/i18n/Localization", replacement: path("../portal/src/lib/localization.ts") },
      { find: /^#plex\//, replacement: path("../../node_modules/@ibm/plex-sans/fonts/split/woff2/") },
    ],
    dedupe: ["react", "react-dom"],
  },
  build: { target: "es2022", modulePreload: { polyfill: false }, chunkSizeWarningLimit: 1200 },
  server: { port: 8082, proxy: { "/api": api } },
}));
