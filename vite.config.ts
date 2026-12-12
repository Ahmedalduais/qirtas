import path from "path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig(() => ({
  plugins: [react(), tailwindcss()],

  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },

  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },

  build: {
    // Tauri ships Chromium 105+ (WebView2) / WebKit 16+, so down-levelling
    // below that only adds helpers to the bundle.
    target: "es2021",
    cssTarget: "chrome105",
    minify: "oxc",
    sourcemap: false,
    // The size report is only a build-time nicety; it costs extra work.
    reportCompressedSize: false,
    // WebView2/WebKit support modulepreload natively.
    modulePreload: { polyfill: false },
    // Keep tiny assets inline to save a request each, but leave fonts and
    // images on disk so they stay cacheable.
    assetsInlineLimit: 4096,
    // The app shell is one dense local file; the 500 kB web warning assumes a
    // network download and is noise for a desktop bundle.
    chunkSizeWarningLimit: 1200,
  },
}));
