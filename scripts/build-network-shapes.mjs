/**
 * Předpočítá ZAOBLENÉ tvary KOLEJOVÝCH linek (tramvaj, metro, vlak) ze `shapes.txt` v PID GTFS
 * do kompaktního bundlu — mapa je pak vykreslí jako křivky (ne lomené spojnice
 * zastávek). Offline (Node) parsuje celý shapes.txt; app ho jen čte, takže se
 * nezpomalí import v prohlížeči (proto GTFS import shapes.txt schválně ignoruje).
 *
 * Klíč = název linky (route_short_name: „A"/„9"/„22"…), hodnota = 1 reprezentativní
 * tvar (nejdelší přes oba směry), downsamplovaný na body ~≥25 m od sebe
 * (u vlaků ~≥200 m - jezdí desítky km za Prahu a mírné oblouky hustotu nepotřebují).
 *
 * Autobusy schválně nejsou: ~700 linek a 6 410 tvarů by z bundlu udělalo balvan.
 *
 * Spuštění:  node scripts/build-network-shapes.mjs <PID_GTFS.zip>
 * Výstup:    src/data/network-shapes.json
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync, strFromU8 } from 'fflate';

const __dirname = dirname(fileURLToPath(import.meta.url));
const zipPath = process.argv[2];
if (!zipPath) {
  console.error('Použití: node scripts/build-network-shapes.mjs <PID_GTFS.zip>');
  process.exit(1);
}

function parseCsv(text) {
  const rows = [];
  let field = '', row = [], inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch !== '\r') field += ch;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  const header = rows.shift().map((h) => h.replace(/^﻿/, '').trim());
  return { header, rows };
}
function objs(csv) {
  return csv.rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(csv.header.map((h, i) => [h, r[i] ?? ''])));
}

const zip = unzipSync(readFileSync(zipPath));
const read = (n) => (zip[n] ? objs(parseCsv(strFromU8(zip[n]))) : []);

const routes = read('routes.txt');   // route_id, route_short_name, route_type
const trips = read('trips.txt');     // route_id, shape_id, ...
const shapesCsv = zip['shapes.txt'] ? parseCsv(strFromU8(zip['shapes.txt'])) : { header: [], rows: [] };

// Kolejová doprava: tramvaj (0), metro (1), vlak (2).
// Autobusy schválně NE - v PID je jich ~700 s 6 410 unikátními tvary, což by
// z předpočítaného souboru udělalo několikamegabajtový balvan v bundlu.
const RAIL_TYPES = new Set(['0', '1', '2']);
const wanted = new Map(); // route_id -> short_name
const railType = new Map(); // route_id -> route_type
for (const r of routes) {
  if (RAIL_TYPES.has(r.route_type)) {
    wanted.set(r.route_id, r.route_short_name || r.route_id);
    railType.set(r.route_id, r.route_type);
  }
}

// route -> shape_id (reprezentativní: nejčastější shape mezi tripy dané linky).
const shapeCountByRoute = new Map(); // route_id -> Map(shape_id -> count)
const ci = shapesCsv.header;
for (const t of trips) {
  if (!wanted.has(t.route_id) || !t.shape_id) continue;
  let m = shapeCountByRoute.get(t.route_id);
  if (!m) { m = new Map(); shapeCountByRoute.set(t.route_id, m); }
  m.set(t.shape_id, (m.get(t.shape_id) || 0) + 1);
}

// Které shape_id vůbec potřebujeme (kvůli jednomu průchodu shapes.txt).
const neededShapes = new Set();
for (const m of shapeCountByRoute.values()) for (const sid of m.keys()) neededShapes.add(sid);

// Načti body jen potřebných shapes (shapes.txt je velký → jeden průchod).
const idxId = ci.indexOf('shape_id');
const idxLat = ci.indexOf('shape_pt_lat');
const idxLon = ci.indexOf('shape_pt_lon');
const idxSeq = ci.indexOf('shape_pt_sequence');
const shapePts = new Map(); // shape_id -> [{seq, lat, lon}]
for (const r of shapesCsv.rows) {
  const sid = r[idxId];
  if (!neededShapes.has(sid)) continue;
  let arr = shapePts.get(sid);
  if (!arr) { arr = []; shapePts.set(sid, arr); }
  arr.push({ seq: Number(r[idxSeq]), lat: Number(r[idxLat]), lon: Number(r[idxLon]) });
}

// Downsample: ponech body vzdálené ≥ minM metrů (zachová křivky, zmenší data).
const R = 6371000, toRad = (d) => (d * Math.PI) / 180;
function distM(a, b) {
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lon - a.lon);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
function downsample(pts, minM = 25) {
  const s = [...pts].sort((a, b) => a.seq - b.seq);
  const out = [];
  for (const p of s) {
    if (out.length === 0 || distM(out[out.length - 1], p) >= minM) out.push(p);
  }
  if (out.length && s.length && out[out.length - 1] !== s[s.length - 1]) out.push(s[s.length - 1]);
  return out.map((p) => [Math.round(p.lat * 1e5) / 1e5, Math.round(p.lon * 1e5) / 1e5]);
}

// Pro každý název linky vezmi nejdelší reprezentativní tvar (přes všechny route_id/směry).
const byName = new Map(); // short_name -> {points, len}
for (const [routeId, shapeCounts] of shapeCountByRoute) {
  const name = wanted.get(routeId);
  // nejčastější shape_id téhle route
  let bestSid = null, bestCount = -1;
  for (const [sid, cnt] of shapeCounts) if (cnt > bestCount) { bestCount = cnt; bestSid = sid; }
  const pts = bestSid && shapePts.get(bestSid);
  if (!pts || pts.length < 2) continue;
  // Vlaky jezdí desítky kilometrů za Prahu a jejich oblouky jsou mírné. Hustota
  // jako u tramvají by soubor nafoukla na 1,4 MB; při 200 m je to 484 kB
  // (122 kB gzip) a na mapě to vypadá pořád hladce.
  const line = downsample(pts, railType.get(routeId) === '2' ? 200 : 25);
  // délka pro výběr nejdelšího reprezentanta
  let len = 0;
  for (let i = 1; i < line.length; i++) len += distM({ lat: line[i - 1][0], lon: line[i - 1][1] }, { lat: line[i][0], lon: line[i][1] });
  const cur = byName.get(name);
  if (!cur || len > cur.len) byName.set(name, { points: line, len });
}

const shapes = {};
for (const [name, v] of byName) shapes[name] = v.points;

const dest = resolve(__dirname, '../src/data/network-shapes.json');
mkdirSync(dirname(dest), { recursive: true });
writeFileSync(dest, JSON.stringify({ source: 'PID GTFS shapes.txt', generatedAt: new Date().toISOString().slice(0, 10), shapes }, null, 0));
const total = Object.values(shapes).reduce((s, a) => s + a.length, 0);
console.log(`Hotovo: ${Object.keys(shapes).length} kolejových linek (tram+metro+vlak), ${total} bodů → ${dest}`);
console.log('Linky:', Object.keys(shapes).sort().join(', '));
