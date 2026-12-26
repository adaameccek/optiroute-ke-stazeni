/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';

/** Funkce bez klíče (vlaky, volná místa) si místní vývoj spouští sám. */
function localApi(names: string[]): Plugin {
  type Answer = { statusCode: number; setHeader(n: string, v: string): void; end(body: string): void };
  const serve = (name: string) => async (req: { url?: string }, res: Answer): Promise<void> => {
    const { default: handler } = (await import(`./api/${name}.js`)) as { default: (r: Request) => Promise<Response> };
    const answer = await handler(new Request(new URL(req.url ?? '/', 'http://localhost')));
    res.statusCode = answer.status;
    res.setHeader('content-type', 'application/json');
    res.end(await answer.text());
  };
  const mount = (use: (path: string, fn: (req: { url?: string }, res: Answer) => void) => unknown): void => {
    for (const name of names) use(`/api/${name}`, (req, res) => void serve(name)(req, res));
  };
  return {
    name: 'optiroute-local-api',
    configureServer: (server) => mount((path, fn) => server.middlewares.use(path, fn)),
    configurePreviewServer: (server) => mount((path, fn) => server.middlewares.use(path, fn)),
  };
}

export default defineConfig({
  // Jízdní řád sestavuje `npm run build:data` do public/data; vývojový server i build ho berou odtud.
  base: './',
  plugins: [localApi(['vlaky', 'mista'])],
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
