/**
 * Hledání zastávek podle názvu, bez sítě. Nástupiště jednoho uzlu PID se slučují
 * do jedné položky, takže „Hlavní nádraží“ je v našeptávači jednou a chodí se
 * odtud na kteroukoli kolej.
 */
import type { Timetable, Vehicle } from './timetable';

export interface StopPlace {
  name: string;
  lat: number;
  lng: number;
  node: number;
  zone: string;
  vehicles: Vehicle[];
  /** Kolik vzorů odsud jede; větší uzel má v nabídce přednost. */
  weight: number;
}

const VEHICLE_ORDER: Vehicle[] = ['metro', 'train', 'tram', 'trolleybus', 'bus', 'funicular', 'ferry'];

export function buildStopPlaces(tt: Timetable): StopPlace[] {
  interface Acc {
    name: string;
    node: number;
    zone: string;
    lat: number;
    lng: number;
    count: number;
    weight: number;
    vehicles: Set<Vehicle>;
  }
  const groups = new Map<string, Acc>();
  tt.stops.forEach((s, i) => {
    const sp = tt.stopPatterns[i];
    if (!sp.length) return;
    const key = `${s.node || s.id}|${s.name}`;
    let g = groups.get(key);
    if (!g) {
      g = { name: s.name, node: s.node, zone: s.zone, lat: 0, lng: 0, count: 0, weight: 0, vehicles: new Set() };
      groups.set(key, g);
    }
    g.lat += s.lat;
    g.lng += s.lng;
    g.count++;
    g.weight += sp.length / 2;
    for (let j = 0; j < sp.length; j += 2) g.vehicles.add(tt.routes[tt.patterns[sp[j]].route].vehicle);
  });
  return [...groups.values()].map((g) => ({
    name: g.name,
    node: g.node,
    zone: g.zone,
    lat: g.lat / g.count,
    lng: g.lng / g.count,
    weight: g.weight,
    vehicles: VEHICLE_ORDER.filter((v) => g.vehicles.has(v)),
  }));
}

/** Malá písmena bez diakritiky a interpunkce; „nám.“ najde „Náměstí“. */
export function normalizeName(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Každé slovo dotazu musí začínat některé slovo názvu; čím přesnější, tím líp. */
function score(name: string, query: string, words: string[]): number {
  if (name === query) return 4;
  if (name.startsWith(query)) return 3;
  const parts = name.split(' ');
  if (words.every((w) => parts.some((p) => p.startsWith(w)))) return 2;
  return query.length >= 3 && name.includes(query) ? 1 : 0;
}

const normalized = new WeakMap<StopPlace, string>();

export function searchStops(places: StopPlace[], text: string, limit = 6): StopPlace[] {
  const query = normalizeName(text);
  if (query.length < 2) return [];
  const words = query.split(' ');
  const hits: Array<{ place: StopPlace; score: number }> = [];
  for (const place of places) {
    let name = normalized.get(place);
    if (name === undefined) normalized.set(place, (name = normalizeName(place.name)));
    const s = score(name, query, words);
    if (s > 0) hits.push({ place, score: s });
  }
  hits.sort(
    (a, b) =>
      b.score - a.score || b.place.weight - a.place.weight || a.place.name.localeCompare(b.place.name, 'cs'),
  );
  return hits.slice(0, limit).map((h) => h.place);
}
