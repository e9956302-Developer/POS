import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: {
    // One React copy for app, tests (SSR) and build; a second copy in the
    // workspace root breaks element identity ("Objects are not valid as a
    // React child") when icons are stored as elements in data arrays.
    dedupe: ["react", "react-dom"]
  },
  ssr: { noExternal: ["lucide-react"] },
  server: {
    host: true,
    port: 5173
  }
});
