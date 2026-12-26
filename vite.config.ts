/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

export default defineConfig({
  // Jízdní řád sestavuje `npm run build:data` do public/data; vývojový server i build ho berou odtud.
  base: './',
  build: {
    target: 'es2022',
    // Bez veřejných sourcemap, ať se zdroj s komentáři neservíruje ven.
    sourcemap: false,
  },
  worker: { format: 'es' },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
