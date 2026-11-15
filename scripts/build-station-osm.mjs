/**
 * Předzpracování dat pro featuru #2B — SCHÉMA STANICE z OpenStreetMap.
 *
 * Pro každou stanici metra (z pid-metro.json) stáhne z Overpass API prvky
 * uvnitř/u stanice — VÝSTUPY (subway_entrance), ESKALÁTORY (steps+conveying),
 * VÝTAHY (elevator) a KOŠE (waste_basket) — a promítne je na PODÉLNOU OSU
 * nástupiště (danou boarding areas vozů z pid-metro.json). Výsledek je kompaktní
 * schéma: osa koleje + značky s pozicí t∈[0,1] podél nástupiště.
 *
 * Pozn.: SLOUPY (man_made=column) v pražském metru v OSM NEJSOU (ověřeno) —
 * do schématu je z dat umístit nelze; doplní je až ruční sběr (viz docs).
 *
 * Spuštění:  node scripts/build-station-osm.mjs
 * Výstup:    src/data/exits/pid-metro-osm.json
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const metro = JSON.parse(readFileSync(resolve(__dirname, '../src/data/exits/pid-metro.json'), 'utf8'));
// Tvary linek metra — fallback osy pro stanice bez OSM polygonu (tečna kolejí).
const shapesJson = JSON.parse(readFileSync(resolve(__dirname, '../src/data/network-shapes.json'), 'utf8')).shapes;
const METRO_SHAPES = ['A', 'B', 'C']
  .map((k) => shapesJson[k])
  .filter((pts) => Array.isArray(pts) && pts.length >= 2);

// Souřadnice stanic (střed první koleje) pro Overpass `around`.
const stationCoords = [];
for (const st of metro.stations) {
  const t = st.tracks.find((x) => x.lat !== undefined && x.lng !== undefined);
  if (t) stationCoords.push([t.lat, t.lng]);
}
const aroundList = stationCoords.map(([la, ln]) => `${la},${ln}`).join(',');

// Jediný dotaz omezený `around` na okolí stanic (ne celá Praha — jinak tisíce košů).
const query = `[out:json][timeout:180];
(
  node["railway"="subway_entrance"](around:170,${aroundList});
  node["highway"="elevator"](around:130,${aroundList});
  way["highway"="elevator"](around:130,${aroundList});
  way["highway"="steps"]["conveying"](around:130,${aroundList});
  node["amenity"="waste_basket"](around:90,${aroundList});
  way["railway"="platform"](around:60,${aroundList});
  way["public_transport"="platform"](around:60,${aroundList});
);
out tags geom;`;

const ENDPOINT = 'https://overpass-api.de/api/interpreter';

function overpass(q, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try {
      const out = execFileSync(
        'curl',
        ['-s', '--max-time', '200', '-H', 'User-Agent: OptiRoute/1.0 (station schema builder)', '--data-urlencode', `data=${q}`, ENDPOINT],
        { maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
      );
      if (out.includes('too many requests') || out.includes('rate_limited') || out.trim() === '') throw new Error('rate limited / prázdné');
      const json = JSON.parse(out);
      if (!json.elements) throw new Error('bez elements');
      return json;
    } catch (e) {
      console.error(`Overpass pokus ${i + 1}/${tries} selhal: ${e.message}. Čekám…`);
      execFileSync('sleep', ['6']);
    }
  }
  throw new Error('Overpass nedostupný po několika pokusech');
}

console.log(`Stahuji z Overpass pro ${stationCoords.length} stanic…`);
const data = overpass(query);
console.log(`OSM elementů: ${data.elements.length}`);

const R = 6371000;
const toRad = (d) => (d * Math.PI) / 180;
function distM(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const la1 = toRad(a.lat);
  const la2 = toRad(b.lat);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
// Bod z OSM elementu (node = lat/lon, way = centroid z geometry/center).
function elPoint(e) {
  if (e.type === 'node') return { lat: e.lat, lng: e.lon };
  if (e.center) return { lat: e.center.lat, lng: e.center.lon };
  if (e.geometry && e.geometry.length) {
    const n = e.geometry.length;
    return {
      lat: e.geometry.reduce((s, g) => s + g.lat, 0) / n,
      lng: e.geometry.reduce((s, g) => s + g.lon, 0) / n,
    };
  }
  return null;
}
function classify(e) {
  const t = e.tags || {};
  if (t.railway === 'subway_entrance') return { kind: 'exit', label: (t.ref || t.name || 'výstup').toString() };
  if (t.highway === 'elevator') return { kind: 'elevator', label: 'výtah' };
  if (t.highway === 'steps' && t.conveying) return { kind: 'escalator', label: 'eskalátor' };
  if (t.amenity === 'waste_basket') return { kind: 'basket', label: 'koš' };
  return null;
}

// Lokální metry kolem počátku (equirektangulární) a zpět.
function local(origin, p) {
  const latR = toRad(origin.lat);
  return [(p.lng - origin.lng) * 111320 * Math.cos(latR), (p.lat - origin.lat) * 110574];
}
function unlocal(origin, x, y) {
  const latR = toRad(origin.lat);
  return { lat: origin.lat + y / 110574, lng: origin.lng + x / (111320 * Math.cos(latR)) };
}

// Polygony nástupišť z OSM (pro stanice s <2 boarding areas — osu spočteme PCA).
const platforms = data.elements.filter(
  (e) => e.type === 'way' && e.geometry && e.geometry.length >= 3 &&
    e.tags && (e.tags.railway === 'platform' || e.tags.public_transport === 'platform'),
);

// Hlavní osa polygonu (PCA) → koncové body A/B v lat/lng.
function platformAxis(poly) {
  const cLat = poly.reduce((s, p) => s + p.lat, 0) / poly.length;
  const cLng = poly.reduce((s, p) => s + p.lon, 0) / poly.length;
  const origin = { lat: cLat, lng: cLng };
  const pts = poly.map((p) => local(origin, { lat: p.lat, lng: p.lon }));
  let sxx = 0, sxy = 0, syy = 0;
  for (const [x, y] of pts) { sxx += x * x; sxy += x * y; syy += y * y; }
  const n = pts.length; sxx /= n; sxy /= n; syy /= n;
  const tr = sxx + syy, det = sxx * syy - sxy * sxy;
  const l1 = tr / 2 + Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  let vx = sxy, vy = l1 - sxx;
  if (Math.hypot(vx, vy) < 1e-9) { vx = 1; vy = 0; }
  const len = Math.hypot(vx, vy); vx /= len; vy /= len;
  let mn = Infinity, mx = -Infinity;
  for (const [x, y] of pts) { const t = x * vx + y * vy; mn = Math.min(mn, t); mx = Math.max(mx, t); }
  return { A: unlocal(origin, vx * mn, vy * mn), B: unlocal(origin, vx * mx, vy * mx) };
}

// Tečna tvaru linky v místě koleje — poslední fallback osy (stanice, kde chybí
// jak ≥2 boarding areas, tak použitelný OSM polygon: Flora, Hradčanská, Letňany,
// Lužiny, Roztyly, Zličín). Nástupiště je rovnoběžné s kolejemi, střed = kolej,
// délka = 4 rozteče vozů (~72 m, stejně jako osy z boarding areas).
function shapeTangentAxis(track) {
  const P = { lat: track.lat, lng: track.lng };
  let best = null; // { d, pts, i, t } — nejbližší segment přes všechny tvary A/B/C
  for (const pts of METRO_SHAPES) {
    for (let i = 0; i < pts.length - 1; i++) {
      const a = { lat: pts[i][0], lng: pts[i][1] };
      const b = { lat: pts[i + 1][0], lng: pts[i + 1][1] };
      const [bx, by] = local(a, b);
      const [px, py] = local(a, P);
      const len2 = bx * bx + by * by || 1;
      const t = Math.max(0, Math.min(1, (px * bx + py * by) / len2));
      const d = Math.hypot(px - bx * t, py - by * t);
      if (!best || d < best.d) best = { d, pts, i, t };
    }
  }
  if (!best || best.d > 60) return null; // kolej neleží na žádném tvaru
  const at = (j) => ({ lat: best.pts[j][0], lng: best.pts[j][1] });
  const segA = at(best.i), segB = at(best.i + 1);
  const near = {
    lat: segA.lat + (segB.lat - segA.lat) * best.t,
    lng: segA.lng + (segB.lng - segA.lng) * best.t,
  };
  // Směr = spojnice bodů ~50 m před a za nejbližším místem (vyhladí lomené segmenty).
  let fwd = near;
  for (let j = best.i + 1, acc = 0; j < best.pts.length && acc < 50; j++) {
    acc += distM(fwd, at(j));
    fwd = at(j);
  }
  let back = near;
  for (let j = best.i, acc = 0; j >= 0 && acc < 50; j--) {
    acc += distM(back, at(j));
    back = at(j);
  }
  const dir = local(back, fwd);
  const dl = Math.hypot(dir[0], dir[1]);
  if (dl < 20) return null; // degenerovaný konec tvaru
  const HALF = 36; // polovina rozpětí středů vozů 1–5
  const [ux, uy] = [dir[0] / dl, dir[1] / dl];
  return {
    A: unlocal(P, -ux * HALF, -uy * HALF),
    B: unlocal(P, ux * HALF, uy * HALF),
    src: 'line-shape',
  };
}

// Osa koleje: z ≥2 boarding areas (spolehlivé), z OSM polygonu nástupiště,
// nebo z tečny tvaru linky (poslední záchrana).
function computeAxis(track, carCount) {
  const areas = [...(track.areas || [])].sort((a, b) => a.car - b.car);
  if (areas.length >= 2) {
    const first = areas[0], last = areas[areas.length - 1];
    const spanCars = last.car - first.car || 1;
    const lerp = (c) => ({
      lat: first.lat + ((last.lat - first.lat) * (c - first.car)) / spanCars,
      lng: first.lng + ((last.lng - first.lng) * (c - first.car)) / spanCars,
    });
    return { A: lerp(1), B: lerp(carCount), src: 'boarding' };
  }
  // <2 areas: najdi nejbližší polygon nástupiště k souřadnici koleje.
  // (Sanity check délky 45–260 m níže ochrání před špatným/malým polygonem.)
  let ax = null;
  let bestPl = null, bestD = 45;
  for (const pl of platforms) {
    const c = elPoint(pl);
    if (!c) continue;
    const d = distM(c, { lat: track.lat, lng: track.lng });
    if (d < bestD) { bestD = d; bestPl = pl; }
  }
  if (bestPl) {
    const { A, B } = platformAxis(bestPl.geometry);
    // Sanity: reálné nástupiště metra má ~60–160 m; jinak jde o špatný polygon.
    const plLen = Math.hypot(...local(A, B));
    if (plLen >= 45 && plLen <= 260) ax = { A, B, src: 'osm-platform' }; // NaN neprojde
  }
  if (!ax) ax = shapeTangentAxis(track);
  if (!ax) return null;
  // Orientace osy podle jediné boarding area (aby vůz seděl na správné straně).
  if (areas.length === 1) {
    const a = areas[0];
    const axis = local(ax.A, ax.B);
    const len2 = axis[0] * axis[0] + axis[1] * axis[1] || 1;
    const va = local(ax.A, { lat: a.lat, lng: a.lng });
    const tArea = (va[0] * axis[0] + va[1] * axis[1]) / len2;
    const expected = (a.car - 1) / (carCount - 1);
    if (Math.abs(tArea - expected) > Math.abs(tArea - (1 - expected))) {
      const tmp = ax.A; ax.A = ax.B; ax.B = tmp; // otoč
    }
  }
  return ax;
}

const out = [];
for (const st of metro.stations) {
  const center = st.tracks.find((x) => x.lat !== undefined) || {};
  if (center.lat === undefined) continue;
  const tracksOut = [];
  for (const track of st.tracks) {
    if (track.lat === undefined) continue;
    const carCount = metro.carCount || 5;
    // Osa nástupiště: z ≥2 boarding areas, nebo (u stanic s 1 area) z OSM polygonu.
    const ax = computeAxis(track, carCount);
    if (!ax) continue;
    const { A, B } = ax;
    const axis = local(A, B);
    const axisLen = Math.hypot(axis[0], axis[1]) || 1;
    const projT = (p) => {
      const v = local(A, p);
      return (v[0] * axis[0] + v[1] * axis[1]) / (axisLen * axisLen); // t podél osy (0 = vůz 1, 1 = poslední)
    };
    // Vozy 1…carCount rovnoměrně podél osy.
    const cars = [];
    for (let c = 1; c <= carCount; c++) cars.push({ car: c, t: (c - 1) / (carCount - 1) });
    // OSM značky do ~120 m od osy koleje, promítnuté na osu.
    const marks = [];
    for (const e of data.elements) {
      const c = classify(e);
      const p = elPoint(e);
      if (!c || !p) continue;
      if (distM(p, { lat: track.lat, lng: track.lng }) > 100) continue;
      const t = projT(p);
      if (t < -0.35 || t > 1.35) continue; // mimo nástupiště (+ malá rezerva)
      marks.push({ kind: c.kind, label: c.label, t: Math.round(t * 1000) / 1000 });
    }
    // Dedup blízkých značek stejného druhu (koše/eskalátory bývají shluky).
    marks.sort((a, b) => a.t - b.t);
    let dedup = [];
    for (const m of marks) {
      const last = dedup[dedup.length - 1];
      if (last && last.kind === m.kind && Math.abs(last.t - m.t) < 0.06) continue;
      dedup.push(m);
    }
    // Omez počet košů/eskalátorů/výtahů (schéma nemá být přeplněné).
    const cap = { basket: 5, escalator: 6, elevator: 4 };
    const counts = {};
    dedup = dedup.filter((m) => {
      if (cap[m.kind] === undefined) return true;
      counts[m.kind] = (counts[m.kind] || 0) + 1;
      return counts[m.kind] <= cap[m.kind];
    });
    tracksOut.push({
      platformId: track.platformId,
      platformCode: track.platformCode,
      lengthM: Math.round(axisLen),
      cars,
      marks: dedup,
    });
  }
  if (tracksOut.length) out.push({ station: st.station, stationId: st.stationId, tracks: tracksOut });
}

const dest = resolve(__dirname, '../src/data/exits/pid-metro-osm.json');
mkdirSync(dirname(dest), { recursive: true });
writeFileSync(dest, JSON.stringify({ source: 'OpenStreetMap (Overpass)', note: 'sloupy v OSM nejsou; koše/eskalátory/výstupy promítnuté na osu nástupiště', stations: out }, null, 0));
const nMarks = out.reduce((s, x) => s + x.tracks.reduce((a, t) => a + t.marks.length, 0), 0);
console.log(`Hotovo: ${out.length} stanic, ${nMarks} značek (výstupy/eskalátory/výtahy/koše) → ${dest}`);
const sample = out.find((s) => s.tracks.some((t) => t.marks.some((m) => m.kind === 'basket')));
if (sample) console.log('Ukázka:', JSON.stringify(sample.tracks[0], null, 0).slice(0, 500));
