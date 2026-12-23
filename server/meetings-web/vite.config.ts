import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// The Meetings dashboard. Builds to dist/, which Maeve Core serves at /meetings/ (src/meetings/index.ts).
export default defineConfig({
  base: '/meetings/',
  plugins: [react(), tailwindcss()],
  define: { 'process.env.IS_PREACT': JSON.stringify('false') }, // Excalidraw reads this at runtime
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  build: { chunkSizeWarningLimit: 1200 },
});
