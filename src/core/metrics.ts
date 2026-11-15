/**
 * Řazení, filtrování, štítky a skóre doporučení nad množinou itinerářů.
 */
import type { Itinerary, SortKey, SortOptions } from './types';

export const SORT_LABELS: Record<SortKey, string> = {
  score: 'Doporučené',
  time: 'Nejrychlejší',
  arrival: 'Nejdřívější příjezd',
  departure: 'Nejpozdější odjezd',
  cost: 'Nejlevnější',
  wait: 'Nejméně čekání',
  emissions: 'Nejekologičtější',
  distance: 'Nejkratší',
  comfort: 'Nejpohodlnější',
  transfers: 'Nejméně přestupů',
};

export function defaultSortOptions(): SortOptions {
  return {
    key: 'score',
    carFreeOnly: false,
    accessibleOnly: false,
    // wait = penalizace prostojů („minimalizace čekání"): při jinak
    // srovnatelných trasách se preferuje pohyb před stáním na zastávce.
    // Od v2 je to plnohodnotná uživatelská váha (parametr weights.wait).
    weights: { time: 1, cost: 0.5, comfort: 0.3, emissions: 0.3, wait: 0.3 },
  };
}

/** Povolené klíče řazení (whitelist pro sanitizaci importu/sdílení). */
export const SORT_KEYS: SortKey[] = [
  'time', 'arrival', 'departure', 'cost', 'wait', 'emissions', 'distance', 'comfort', 'transfers', 'score',
];

/**
 * Sanitizace voleb řazení z NEDŮVĚRYHODNÉHO zdroje (sdílení/import, i vnořené
 * v profilu hledání). Jeden validátor pro obě cesty - dřív top-level `sort`
 * whitelist hlídal, ale `sort` uvnitř profilu hledání se jen přetypoval, takže
 * neznámý klíč tiše rozbil řazení i <select>.
 */
export function sanitizeSort(raw: unknown, fallback: SortOptions = defaultSortOptions()): SortOptions {
  if (!raw || typeof raw !== 'object') return fallback;
  const s = raw as Partial<SortOptions>;
  const w = (s.weights ?? {}) as Record<string, unknown>;
  const weight = (k: keyof SortOptions['weights']): number =>
    Number.isFinite(w[k]) ? Math.min(1, Math.max(0, w[k] as number)) : fallback.weights[k];
  return {
    key: typeof s.key === 'string' && (SORT_KEYS as string[]).includes(s.key) ? (s.key as SortKey) : fallback.key,
    carFreeOnly: s.carFreeOnly === true,
    accessibleOnly: s.accessibleOnly === true,
    weights: {
      time: weight('time'), cost: weight('cost'), comfort: weight('comfort'),
      emissions: weight('emissions'), wait: weight('wait'),
    },
  };
}

/** Normalizované skóre 0-1 (nižší = lepší) podle vah uživatele vč. čekání. */
export function score(it: Itinerary, all: Itinerary[], w: SortOptions['weights']): number {
  const norm = (v: number, min: number, max: number): number =>
    max - min < 1e-9 ? 0 : (v - min) / (max - min);
  const ts = all.map((x) => x.totalMin);
  const cs = all.map((x) => x.cost);
  const es = all.map((x) => x.emissions);
  const ws = all.map((x) => x.waitMin);
  const t = norm(it.totalMin, Math.min(...ts), Math.max(...ts));
  const c = norm(it.cost, Math.min(...cs), Math.max(...cs));
  const e = norm(it.emissions, Math.min(...es), Math.max(...es));
  const waitN = norm(it.waitMin, Math.min(...ws), Math.max(...ws));
  // Komfort normalizujeme min-max přes sadu jako ostatní kritéria (dřív absolutně
  // (5-komfort)/4, takže při blízkých komfortech byla váha komfortu utlumená a
  // její význam závisel na datech - nekonzistentní se zbylými čtyřmi).
  const cfs = all.map((x) => 5 - x.comfort);
  const comfortPenalty = norm(5 - it.comfort, Math.min(...cfs), Math.max(...cfs)); // 0 = nejlepší komfort v sadě
  const wSum = w.time + w.cost + w.comfort + w.emissions + w.wait || 1;
  return (
    (w.time * t + w.cost * c + w.comfort * comfortPenalty + w.emissions * e + w.wait * waitN) /
    wSum
  );
}

/** Seřadí a vyfiltruje itineráře podle voleb. Vrací novou kopii. */
export function sortItineraries(items: Itinerary[], opts: SortOptions): Itinerary[] {
  let out = [...items];
  if (opts.carFreeOnly) out = out.filter((i) => i.carFree);
  if (opts.accessibleOnly) out = out.filter((i) => i.accessible);

  const cmpNum = (sel: (i: Itinerary) => number) => (a: Itinerary, b: Itinerary) =>
    sel(a) - sel(b) || a.totalMin - b.totalMin;

  switch (opts.key) {
    case 'time':
      out.sort(cmpNum((i) => i.totalMin));
      break;
    case 'arrival':
      out.sort(cmpNum((i) => i.arrivalMs));
      break;
    case 'departure':
      // Nejpozdější odjezd nahoře.
      out.sort((a, b) => b.departureMs - a.departureMs || a.totalMin - b.totalMin);
      break;
    case 'cost':
      out.sort(cmpNum((i) => i.cost));
      break;
    case 'wait':
      out.sort(cmpNum((i) => i.waitMin));
      break;
    case 'emissions':
      out.sort(cmpNum((i) => i.emissions));
      break;
    case 'distance':
      out.sort(cmpNum((i) => i.distanceKm));
      break;
    case 'comfort':
      out.sort((a, b) => b.comfort - a.comfort || a.totalMin - b.totalMin);
      break;
    case 'transfers':
      out.sort(cmpNum((i) => i.transfers));
      break;
    case 'score':
      out.sort(cmpNum((i) => score(i, items, opts.weights)));
      break;
  }
  return out;
}

/**
 * Přidá štítky („Nejrychlejší", „Nejlevnější"…) napříč množinou.
 * Mutuje pole badges jednotlivých itinerářů (po vyčištění).
 */
export function assignBadges(items: Itinerary[], weights: SortOptions['weights']): void {
  for (const it of items) it.badges = [];
  if (items.length === 0) return;

  const tag = (sel: (i: Itinerary) => number, label: string, lowerBetter = true): void => {
    let best = items[0];
    for (const it of items) {
      if (lowerBetter ? sel(it) < sel(best) : sel(it) > sel(best)) best = it;
    }
    // Štítek dává smysl, jen když varianta opravdu vede (ne při shodě všech).
    const values = items.map(sel);
    const allSame = Math.max(...values) - Math.min(...values) < 1e-9;
    if (!allSame) best.badges.push(label);
  };

  tag((i) => i.totalMin, 'Nejrychlejší');
  tag((i) => i.cost, 'Nejlevnější');
  tag((i) => i.emissions, 'Nejekologičtější');
  tag((i) => i.comfort, 'Nejpohodlnější', false);
  if (items.some((i) => i.waitMin > 0)) tag((i) => i.waitMin, 'Nejméně čekání');

  // Doporučení podle skóre - s vysvětlením, z čeho vychází.
  for (const it of items) it.recommendReason = undefined;
  if (items.length > 1) {
    let best = items[0];
    for (const it of items) {
      if (score(it, items, weights) < score(best, items, weights)) best = it;
    }
    best.badges.unshift('Doporučujeme');
    best.recommendReason = recommendReason(best, items, weights);
  }

  for (const it of items) {
    if (it.transfers === 0 && it.segments.some((s) => s.kind === 'transit')) {
      it.badges.push('Bez přestupů');
    }
  }
}

/**
 * Lidské vysvětlení doporučení: nejlepší vážený kompromis + konkrétní
 * silné stránky (metriky, ve kterých varianta vede nebo je těsně za vedoucí).
 */
export function recommendReason(
  it: Itinerary,
  all: Itinerary[],
  w: SortOptions['weights'],
): string {
  const strengths: string[] = [];
  const nearBest = (sel: (i: Itinerary) => number, tolerance: number): boolean => {
    const best = Math.min(...all.map(sel));
    return sel(it) <= best + tolerance * Math.max(1e-9, best);
  };
  if (nearBest((i) => i.totalMin, 0.05)) strengths.push('čas');
  if (nearBest((i) => i.cost, 0.05)) strengths.push('cena');
  if (it.comfort >= Math.max(...all.map((i) => i.comfort)) - 0.25) strengths.push('komfort');
  if (nearBest((i) => i.emissions, 0.05)) strengths.push('emise');
  if (all.some((i) => i.waitMin > 0.4) && nearBest((i) => i.waitMin, 0.05)) strengths.push('málo čekání');

  const pct = (x: number): number => Math.round(x * 100);
  const weightsTxt = `čas ${pct(w.time)} %, cena ${pct(w.cost)} %, komfort ${pct(w.comfort)} %, emise ${pct(w.emissions)} %, čekání ${pct(w.wait)} %`;
  const base = `Nejlepší vážený kompromis podle vašich vah (${weightsTxt}).`;
  return strengths.length > 0 ? `${base} Vyniká v: ${strengths.join(', ')}.` : base;
}

