import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";

export default defineConfig({
  server: {
    host: "::",
    port: 8080,
  },
  plugins: [react()],
  // Older Android tablets often run an old Chrome: build for Chrome 79+ (Android 4.4+ with an updated Chrome, 5.0+ to be safe).
  build: { target: ["es2019", "chrome79", "safari13", "firefox78"] },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
