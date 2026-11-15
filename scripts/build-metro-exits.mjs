/**
 * Předzpracování dat pro featuru #2 (kterými dveřmi / vagónem).
 *
 * Z PID GTFS feedu (rozšířeného o pathways.txt + vehicle_boardings.txt +
 * vehicle_couplings.txt) vytvoří kompaktní „boarding model" metra:
 * pro každou stanici, kolej (= směr) a výstup/přestup spočítá, který VŮZ
 * soupravy je k danému cíli nejblíž (přes graf chodeb pathways.txt).
 *
 * Výstup: src/data/exits/pid-metro.json — appka ho jen čte, neparsuje 50 MB.
 *
 * Spuštění:  node scripts/build-metro-exits.mjs <cesta-k-PID_GTFS.zip>
 * Potřebuje balík `fflate` (už je v dependencies).
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync, strFromU8 } from 'fflate';

const __dirname = dirname(fileURLToPath(import.meta.url));
const zipPath = process.argv[2];
if (!zipPath) {
  console.error('Použití: node scripts/build-metro-exits.mjs <PID_GTFS.zip>');
  process.exit(1);
}

/** Minimální CSV parser (RFC 4180 – uvozovky, zdvojené uvozovky, čárky v poli). */
function parseCsv(text) {
  const rows = [];
  let field = '';
  let row = [];
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQ = false;
      } else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch === '\r') { /* skip */ }
    else field += ch;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  const header = rows.shift().map((h) => h.replace(/^﻿/, '').trim());
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

const zip = unzipSync(readFileSync(zipPath));
const read = (name) => (zip[name] ? parseCsv(strFromU8(zip[name])) : []);

const stops = read('stops.txt');
const pathways = read('pathways.txt');
const boardings = read('vehicle_boardings.txt'); // vehicle_category_id, child_sequence, boarding_area_id
const couplings = read('vehicle_couplings.txt'); // parent_id, child_id, child_sequence
const levels = read('levels.txt'); // level_id, level_index, level_name

// Patra pro určení směru schodů/eskalátoru (nahoru/dolů).
const levelIndexById = new Map(levels.map((l) => [l.level_id, Number(l.level_index)]));

// Počet vozů soupravy metra (metro_vlak).
const carCount = couplings.filter((c) => c.parent_id === 'metro_vlak').length || 5;

// Vůz (child_sequence) → boarding_area_id (jen metro).
const carByArea = new Map();
for (const b of boardings) {
  if (b.vehicle_category_id !== 'metro_vlak') continue;
  carByArea.set(b.boarding_area_id, Number(b.child_sequence));
}

// Rychlý lookup stopů.
const byId = new Map(stops.map((s) => [s.stop_id, s]));
const stationOf = (s) => {
  // vylez po parent_station až ke stanici (location_type 1) nebo vrať nejvyššího předka
  let cur = s;
  const seen = new Set();
  while (cur && cur.parent_station && byId.has(cur.parent_station) && !seen.has(cur.stop_id)) {
    seen.add(cur.stop_id);
    cur = byId.get(cur.parent_station);
  }
  return cur;
};

// Boarding areas metra = location_type 4, které jsou v carByArea.
const boardingAreas = stops.filter((s) => s.location_type === '4' && carByArea.has(s.stop_id));

// Seskup podle stanice (kořenový předek) a koleje (přímý parent = platforma).
const stations = new Map(); // stationId -> { name, tracks: Map(platformId -> {platformCode, areas:[{id,car,lat,lng}]}) }
for (const ba of boardingAreas) {
  const platform = byId.get(ba.parent_station);
  if (!platform) continue;
  const station = stationOf(platform);
  const stId = station.stop_id;
  if (!stations.has(stId)) stations.set(stId, { id: stId, name: station.stop_name || platform.stop_name, tracks: new Map() });
  const st = stations.get(stId);
  const trackId = platform.stop_id;
  if (!st.tracks.has(trackId)) st.tracks.set(trackId, { platformId: trackId, platformCode: platform.platform_code || '', areas: [] });
  st.tracks.get(trackId).areas.push({
    id: ba.stop_id, car: carByArea.get(ba.stop_id),
    lat: Number(ba.stop_lat), lng: Number(ba.stop_lng ?? ba.stop_lon),
  });
}

// Graf chodeb per stanice: orientovaná hrana s modem, časem a cedulí platnou
// pro daný SMĚR (signposted_as pro from→to, reversed_signposted_as pro to→from).
// Jednosměrné brány (mode 6/7) jen v jednom směru (is_bidirectional=0).
const defaultSec = { '1': 30, '2': 45, '3': 25, '4': 40, '5': 60, '6': 8, '7': 8 };
const MODE_KEY = { '1': 'walkway', '2': 'stairs', '3': 'travelator', '4': 'escalator', '5': 'elevator', '6': 'gate_in', '7': 'gate_out' };
const edges = new Map(); // stopId -> [{to, sec, mode, sign}]
const addEdge = (a, b, sec, mode, sign) => {
  if (!edges.has(a)) edges.set(a, []);
  edges.get(a).push({ to: b, sec, mode, sign: (sign || '').replace(/^"|"$/g, '').trim() });
};
for (const p of pathways) {
  const sec = Number(p.traversal_time) || defaultSec[p.pathway_mode] || 30;
  addEdge(p.from_stop_id, p.to_stop_id, sec, p.pathway_mode, p.signposted_as);
  if (p.is_bidirectional === '1') addEdge(p.to_stop_id, p.from_stop_id, sec, p.pathway_mode, p.reversed_signposted_as);
}

/**
 * Hrany, po kterých se dá projet vozíkem nebo s kočárkem: chodba, travelator,
 * výtah, turnikety. Schody ne, a eskalátor taky ne - na vozík se nedostane.
 */
const BEZ_SCHODU = new Set(['1', '3', '5', '6', '7']);

// Dijkstra od boarding area — vrací vzdálenosti i prev (pro rekonstrukci cesty).
// `bezSchodu` počítá tutéž síť jen po bezbariérových hranách.
function dijkstra(source, bezSchodu = false) {
  const dist = new Map([[source, 0]]);
  const prev = new Map(); // node -> { from, edge }
  const pq = [[0, source]];
  while (pq.length) {
    pq.sort((a, b) => a[0] - b[0]);
    const [d, u] = pq.shift();
    if (d > (dist.get(u) ?? Infinity)) continue;
    for (const e of edges.get(u) || []) {
      if (bezSchodu && !BEZ_SCHODU.has(e.mode)) continue;
      const nd = d + e.sec;
      if (nd < (dist.get(e.to) ?? Infinity)) {
        dist.set(e.to, nd);
        prev.set(e.to, { from: u, edge: e });
        pq.push([nd, e.to]);
      }
    }
  }
  return { dist, prev };
}

const levelOf = (id) => {
  const s = byId.get(id);
  const lid = s && s.level_id;
  return lid && levelIndexById.has(lid) ? levelIndexById.get(lid) : undefined;
};

// Kroky z prev[] od zdroje k cíli: sekvence chodeb/eskalátorů/schodů/výtahů/bran
// s cedulí (dle směru hrany) a směrem nahoru/dolů (dle patra).
function stepsTo(prev, target) {
  const chain = [];
  let cur = target;
  while (prev.has(cur)) {
    const { from, edge } = prev.get(cur);
    chain.push({ from, to: cur, edge });
    cur = from;
  }
  chain.reverse();
  const raw = chain.map(({ from, to, edge }) => {
    const mode = MODE_KEY[edge.mode] || 'walkway';
    let dir = '';
    if (mode === 'escalator' || mode === 'stairs' || mode === 'elevator') {
      const lf = levelOf(from);
      const lt = levelOf(to);
      if (lf !== undefined && lt !== undefined && lf !== lt) dir = lt > lf ? 'nahoru' : 'dolů';
    }
    return { mode, sec: edge.sec, sign: edge.sign, dir };
  });
  // Slouč po sobě jdoucí chodby do jednoho kroku (menší data + čitelnější).
  const out = [];
  for (const s of raw) {
    const last = out[out.length - 1];
    if (last && last.mode === 'walkway' && s.mode === 'walkway') {
      last.sec += s.sec;
      if (s.sign) last.sign = s.sign;
    } else {
      out.push({ ...s });
    }
  }
  // Vynech prázdná pole kvůli velikosti (dir/sign jen když jsou).
  return out.map((s) => {
    const o = { mode: s.mode, sec: s.sec };
    if (s.dir) o.dir = s.dir;
    if (s.sign) o.sign = s.sign;
    return o;
  });
}

// Cíle ve stanici: výstupy (location_type 2) — jméno + cedule z pathways.
const signpostByExit = new Map(); // exitId -> label z pathways (signposted_as)
for (const p of pathways) {
  if (p.signposted_as && byId.get(p.to_stop_id)?.location_type === '2') signpostByExit.set(p.to_stop_id, p.signposted_as);
  if (p.reversed_signposted_as && byId.get(p.from_stop_id)?.location_type === '2') signpostByExit.set(p.from_stop_id, p.reversed_signposted_as);
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : undefined);
const out = [];
for (const st of stations.values()) {
  const exits = stops.filter((s) => s.location_type === '2' && stationOf(s).stop_id === st.id);
  const tracks = [];
  for (const track of st.tracks.values()) {
    // vzdálenost + cesta každé boarding area ke každému výstupu (Dijkstra nad chodbami)
    const areaDist = track.areas.map((a) => {
      const { dist, prev } = dijkstra(a.id);
      const bez = dijkstra(a.id, true);
      return { car: a.car, dist, prev, bezDist: bez.dist, bezPrev: bez.prev };
    });
    const exitList = [];
    for (const ex of exits) {
      let best = null;
      for (const ad of areaDist) {
        const d = ad.dist.get(ex.stop_id);
        if (d !== undefined && (best === null || d < best.d)) best = { car: ad.car, d, prev: ad.prev };
      }
      // Bezbariérová varianta téhož výstupu: jiný vůz i jiná cesta, a často
      // neexistuje vůbec (schody jsou jediná možnost). Appka filtr
      // „jen bezbariérové trasy" nabízí, ale u výstupu radila eskalátor.
      let bezSchodu = null;
      for (const ad of areaDist) {
        const d = ad.bezDist.get(ex.stop_id);
        if (d !== undefined && (bezSchodu === null || d < bezSchodu.d)) {
          bezSchodu = { car: ad.car, d, prev: ad.bezPrev };
        }
      }
      if (best) exitList.push({
        exit: ex.stop_name || ex.stop_id,
        signpost: signpostByExit.get(ex.stop_id) || '',
        car: best.car,
        sec: Math.round(best.d),
        lat: num(ex.stop_lat), lng: num(ex.stop_lon ?? ex.stop_lng),
        steps: stepsTo(best.prev, ex.stop_id),
        ...(bezSchodu
          ? {
              stepFree: {
                car: bezSchodu.car,
                sec: Math.round(bezSchodu.d),
                steps: stepsTo(bezSchodu.prev, ex.stop_id),
              },
            }
          : {}),
      });
    }
    exitList.sort((a, b) => a.car - b.car);
    // Přestupy: cesta chodbami k OSTATNÍM nástupištím stanice (metro↔metro).
    // Cíl je nástupiště druhé koleje — když na něj pathways nevedou přímo,
    // spadne se na jeho boarding areas. Runtime pak páruje podle souřadnic
    // nástupiště dalšího úseku trasy.
    const transferList = [];
    for (const other of st.tracks.values()) {
      if (other.platformId === track.platformId) continue;
      const targets = [other.platformId, ...other.areas.map((a) => a.id)];
      let best = null;
      for (const ad of areaDist) {
        for (const t of targets) {
          const d = ad.dist.get(t);
          if (d !== undefined && (best === null || d < best.d)) best = { car: ad.car, d, prev: ad.prev, target: t };
        }
      }
      if (!best) continue;
      const op = byId.get(other.platformId);
      transferList.push({
        platformId: other.platformId,
        lat: num(op?.stop_lat), lng: num(op?.stop_lon ?? op?.stop_lng),
        car: best.car,
        sec: Math.round(best.d),
        steps: stepsTo(best.prev, best.target),
      });
    }
    // Souřadnice koleje = nástupní stop (Z…P), fallback průměr boarding areas.
    const platStop = byId.get(track.platformId);
    const areas = track.areas
      .filter((a) => Number.isFinite(a.lat) && Number.isFinite(a.lng))
      .map((a) => ({ car: a.car, lat: a.lat, lng: a.lng }))
      .sort((x, y) => x.car - y.car);
    const lat = num(platStop?.stop_lat) ?? (areas.length ? areas.reduce((s, a) => s + a.lat, 0) / areas.length : undefined);
    const lng = num(platStop?.stop_lon ?? platStop?.stop_lng) ?? (areas.length ? areas.reduce((s, a) => s + a.lng, 0) / areas.length : undefined);
    tracks.push({
      platformId: track.platformId,
      platformCode: track.platformCode,
      lat, lng,
      cars: areas.map((a) => a.car),
      areas,
      exits: exitList,
      ...(transferList.length ? { transfers: transferList } : {}),
    });
  }
  if (tracks.some((t) => t.exits.length)) out.push({ station: st.name, stationId: st.id, carCount, tracks });
}

out.sort((a, b) => a.station.localeCompare(b.station, 'cs'));
const dest = resolve(__dirname, '../src/data/exits/pid-metro.json');
mkdirSync(dirname(dest), { recursive: true });
writeFileSync(dest, JSON.stringify({ network: 'PID', carCount, generatedFrom: 'PID_GTFS.zip', generatedAt: new Date().toISOString().slice(0, 10), stations: out }, null, 2));
console.log(`Hotovo: ${out.length} stanic metra, ${carCount} vozů/souprava → ${dest}`);
// Ukázka první stanice s výstupy:
const sample = out.find((s) => s.tracks.some((t) => t.exits.length));
if (sample) console.log('\nUkázka:', JSON.stringify(sample, null, 2).slice(0, 900));
