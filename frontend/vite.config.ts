import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // « a ??= b » gardé tel quel : en le réécrivant pour Firefox 78, esbuild casse
  // la carte 3D (maplibre-gl), qui s'affiche alors sans le parcours.
  esbuild: { supported: { "logical-assignment": true } },
  server: { port: 5173 },
});
