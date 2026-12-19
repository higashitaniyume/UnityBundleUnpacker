import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  build: {
    outDir: path.resolve(__dirname, '../src/Unpacker.App/WebUI'),
    emptyOutDir: true,
    target: 'esnext',
    sourcemap: false,
  },
  server: {
    port: 5178,
    strictPort: true,
  },
});
