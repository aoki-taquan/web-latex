import { cpSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

/** pdf.js needs its CMap and standard-font data at runtime (Japanese PDFs from dvipdfmx use predefined CMaps). */
function pdfjsData(): Plugin {
  return {
    name: 'pdfjs-data',
    apply: 'build',
    closeBundle() {
      for (const dir of ['cmaps', 'standard_fonts']) {
        cpSync(`node_modules/pdfjs-dist/${dir}`, `dist/client/pdfjs/${dir}`, { recursive: true });
      }
    },
  };
}

export default defineConfig({
  root: 'src/client',
  plugins: [pdfjsData()],
  build: {
    outDir: '../../dist/client',
    emptyOutDir: true,
    target: 'es2022',
  },
  server: {
    // `npm run dev:client` for fast UI iteration against a running `wrangler dev`.
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', ws: true },
    },
  },
});
