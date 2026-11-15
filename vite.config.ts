/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import FEED_TARGETS from './feed-targets.json';

/**
 * Proxy pro GTFS feedy: oficiální servery (data.pid.cz, kordis-jmk.cz)
 * neposílají CORS hlavičky, takže je prohlížeč přímo stáhnout nesmí.
 * Dev i preview server proto feedy přeposílá ze same-origin cest /feeds/*.
 * Cílové URL jsou v jednom zdroji `feed-targets.json` (sdílí i api/feeds.js
 * a klient), tady jen odvodíme host + cestu pro proxy.
 * `secure:false`: servery neposílají kompletní certifikační řetězec (chybí
 * intermediate) a Node by spojení odmítl; jde o veřejná open data a obsah se
 * navíc validuje jako zip.
 */
const feedProxy = Object.fromEntries(
  Object.entries(FEED_TARGETS).map(([name, url]) => {
    const u = new URL(url);
    return [`/feeds/${name}`, { target: u.origin, changeOrigin: true, rewrite: () => u.pathname, secure: false }];
  }),
);

export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    // Bez veřejných sourcemap: Vercel je stejně servíruje jako 403 (dead weight
    // v dist/) a zbytečně by zpřístupnily celý TS zdroj vč. komentářů.
    sourcemap: false,
  },
  server: {
    proxy: { ...feedProxy },
  },
  preview: {
    proxy: { ...feedProxy },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
