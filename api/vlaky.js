/**
 * Zpoždění a polohy vlaků po celé republice z otevřeného kanálu GTFS-RT
 * projektu Oběhy (CC0). Kanál má skoro 1 MB v protobufu, appce se z něj pošle
 * jen číslo vlaku, nejbližší zastavení a poloha.
 */
export const config = { runtime: 'edge' };

const FEED = 'https://motis.obehy.cz/get-feeds/cz-czptt-gtfs-rt.pb';
const AGENT = 'OptiRoute/2 (+https://github.com/adaameccek/optiroute-ke-stazeni)';

/** Minimální čtečka protobufu: pole zprávy jako [číslo, typ, hodnota]. */
function* fields(buf, start = 0, end = buf.length) {
  let i = start;
  const varint = () => {
    let value = 0;
    let shift = 1;
    for (;;) {
      const byte = buf[i++];
      value += (byte & 0x7f) * shift;
      if (byte < 128) return value;
      shift *= 128;
    }
  };
  while (i < end) {
    const key = varint();
    const field = Math.floor(key / 8);
    const type = key & 7;
    if (type === 0) yield [field, type, varint()];
    else if (type === 2) {
      const length = varint();
      yield [field, type, [i, i + length]];
      i += length;
    } else if (type === 5) {
      yield [field, type, i];
      i += 4;
    } else if (type === 1) {
      yield [field, type, i];
      i += 8;
    } else return;
  }
}

function read(buf, range) {
  const out = {};
  for (const [field, , value] of fields(buf, range[0], range[1])) (out[field] ??= []).push(value);
  return out;
}

const decoder = new TextDecoder();
const text = (buf, range) => (range ? decoder.decode(buf.subarray(range[0], range[1])) : '');
const trainOf = (buf, vehicle) => (vehicle ? text(buf, read(buf, vehicle)[1]?.[0]).match(/^train:(\d+)$/)?.[1] : undefined);
const timeOf = (buf, event) => (event ? (read(buf, event)[2]?.[0] ?? 0) : 0);

/** Kód stanice z „czptt:stop:CZ:57076:board:3:-“. */
const code = (id) => id.match(/:stop:[A-Z]{2}:(\d+)/)?.[1] ?? '';

export function compactTrains(bytes, now) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const trains = new Map();
  const at = (number) => {
    let row = trains.get(number);
    if (!row) trains.set(number, (row = { number, stops: [] }));
    return row;
  };
  for (const [field, , range] of fields(bytes)) {
    if (field !== 2) continue;
    const entity = read(bytes, range);
    if (entity[3]) {
      const update = read(bytes, entity[3][0]);
      const number = trainOf(bytes, update[3]?.[0]);
      if (!number) continue;
      const all = [];
      for (const r of update[2] ?? []) {
        const stop = read(bytes, r);
        const arr = timeOf(bytes, stop[2]?.[0]);
        const dep = timeOf(bytes, stop[3]?.[0]);
        if (!arr && !dep) continue;
        const assigned = stop[6] ? read(bytes, stop[6][0])[1]?.[0] : stop[4]?.[0];
        all.push([stop[1]?.[0] ?? 0, code(text(bytes, assigned)), arr, dep]);
      }
      // Dvě nejbližší zastavení; když už vlak dojel, to poslední.
      const next = all.filter((s) => (s[3] || s[2]) >= now - 120).slice(0, 2);
      const picked = next.length ? next : all.slice(-1);
      // Vlak má v kanálu i víc úseků; drží se ten, který je na řadě.
      const row = at(number);
      if (next.length && (!row.stops.length || row.stops[0][3] < now - 120 || picked[0][3] < row.stops[0][3])) row.stops = picked;
      else if (!row.stops.length) row.stops = picked;
    }
    if (entity[4]) {
      const vehicle = read(bytes, entity[4][0]);
      const number = trainOf(bytes, vehicle[8]?.[0]);
      if (!number || !vehicle[2]) continue;
      const position = read(bytes, vehicle[2][0]);
      if (position[1] === undefined || position[2] === undefined) continue;
      at(number).position = [
        Math.round(view.getFloat32(position[1][0], true) * 1e5) / 1e5,
        Math.round(view.getFloat32(position[2][0], true) * 1e5) / 1e5,
        vehicle[5]?.[0] ?? Math.round(now),
      ];
    }
  }
  return [...trains.values()].filter((t) => t.stops.length || t.position);
}

export default async function handler() {
  try {
    const res = await fetch(FEED, { headers: { 'User-Agent': AGENT }, signal: AbortSignal.timeout(9000) });
    if (!res.ok) return new Response('{"error":"zdroj neodpovídá"}', { status: 502 });
    const now = Date.now() / 1000;
    const trains = compactTrains(new Uint8Array(await res.arrayBuffer()), now);
    return new Response(JSON.stringify({ at: Math.round(now), v: trains }), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=0, s-maxage=20, stale-while-revalidate=40' },
    });
  } catch {
    return new Response('{"error":"zdroj neodpovídá"}', { status: 502 });
  }
}
