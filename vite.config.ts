/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

export default defineConfig({
  // three.js's WebGPU build alone is ~900 kB minified; that is expected, not a regression.
  build: { target: 'es2023', chunkSizeWarningLimit: 1200 },
  // The vision worker is a module worker (MediaPipe's module WASM loader needs import()).
  worker: { format: 'es' },
  // Dev only: also forward console.info, so the app's 5-second [perf] line reaches the terminal.
  server: { forwardConsole: { logLevels: ['error', 'warn', 'info'] } },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
