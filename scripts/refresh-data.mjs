/**
 * Obnova předpočítaných datových balíčků jedním příkazem:
 *
 *   npm run refresh:data          # stáhne PID GTFS → build:exits + build:shapes → testy
 *   npm run refresh:data -- --osm # navíc build:osm (Overpass — pomalejší, občas vytížený)
 *
 * PID feed se mění průběžně (přestavby stanic, nové cedule, změny tras) —
 * bundlovaná data je zdravé jednou za čas přegenerovat. Skript po sobě
 * ukáže git diff datových souborů; commit + `npm run deploy` zůstává na tobě.
 */
import { execSync } from 'node:child_process';
import { createWriteStream, mkdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const FEED_URL = 'https://data.pid.cz/PID_GTFS.zip';
const withOsm = process.argv.includes('--osm');

const run = (cmd) => {
  console.log(`\n▶ ${cmd}`);
  execSync(cmd, { cwd: root, stdio: 'inherit' });
};

// 1) Stažení feedu (~45 MB) do tempu — streamovaně, ať se nedrží v paměti.
const dir = join(tmpdir(), 'optiroute-refresh');
mkdirSync(dir, { recursive: true });
const zipPath = join(dir, 'PID_GTFS.zip');
console.log(`▶ Stahuji ${FEED_URL} …`);
const res = await fetch(FEED_URL);
if (!res.ok || !res.body) {
  console.error(`Stažení selhalo: HTTP ${res.status}`);
  process.exit(1);
}
await pipeline(Readable.fromWeb(res.body), createWriteStream(zipPath));
console.log(`  → ${zipPath} (${(statSync(zipPath).size / 1e6).toFixed(1)} MB)`);

// 2) Regenerace bundlovaných datasetů.
run(`node scripts/build-metro-exits.mjs "${zipPath}"`);
run(`node scripts/build-network-shapes.mjs "${zipPath}"`);
if (withOsm) run('node scripts/build-station-osm.mjs');
else console.log('\nℹ OSM schémata přeskočena (mění se zřídka) — vynutíš přes: npm run refresh:data -- --osm');

// 3) Testy validují čerstvá data (reálné asserty: Hloubětín, Florenc, Chodov…).
run('npx vitest run');

// 4) Co se změnilo — commit a deploy zůstává vědomé rozhodnutí.
// V dílně (kopie mimo OneDrive) .git není; data se po doběhu vrátí do zdroje a diff patří tam.
if (process.env.DILNA_ZDROJ) {
  console.log(`\nHotovo. Data se vrátí do ${process.env.DILNA_ZDROJ}, diff tam: git diff --stat -- src/data`);
} else {
  console.log('\n▶ Změny v datech:');
  run('git --no-pager diff --stat -- src/data');
  console.log('\nHotovo. Když diff dává smysl: git add src/data && git commit && npm run deploy');
}
