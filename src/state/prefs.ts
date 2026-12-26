/** Nastavení a oblíbená místa, uložené jen v tomhle prohlížeči. */
import type { Vehicle } from '../core/timetable';
import type { PlaceRef } from '../core/view';

export interface Prefs {
  /** Rychlost chůze v m/s. */
  speed: number;
  /** Nejdelší chůze na zastávku (m). */
  maxMeters: number;
  /** Rezerva na přestup (s). */
  slackSec: number;
  wheelchair: boolean;
  banned: Vehicle[];
  theme: 'auto' | 'light' | 'dark';
  /** Režim „víc kroků“. */
  steps: boolean;
  /** O kolik minut později smím kvůli krokům dorazit. */
  stepsExtraMin: number;
  pinned: PlaceRef[];
  recents: PlaceRef[];
  /** Verze výchozích hodnot, ať se nové dostanou i k dřív uloženému nastavení. */
  rev: number;
}

const REV = 1;

export const DEFAULT_PREFS: Prefs = {
  speed: 1.3,
  maxMeters: 2500,
  slackSec: 30,
  wheelchair: false,
  banned: [],
  theme: 'auto',
  steps: true,
  stepsExtraMin: 0,
  pinned: [],
  recents: [],
  rev: REV,
};

const KEY = 'optiroute-v2';
const RECENTS = 6;

type Store = Pick<Storage, 'getItem' | 'setItem'>;

function isPlace(x: unknown): x is PlaceRef {
  const p = x as Partial<PlaceRef> | null;
  return !!p && typeof p.name === 'string' && Number.isFinite(p.lat) && Number.isFinite(p.lng);
}

export function loadPrefs(store: Store = localStorage): Prefs {
  let raw: Partial<Prefs> = {};
  try {
    raw = JSON.parse(store.getItem(KEY) ?? '{}') as Partial<Prefs>;
  } catch {
    // Poškozené nebo nedostupné úložiště: výchozí hodnoty.
  }
  const num = (v: unknown, def: number): number => (typeof v === 'number' && v > 0 ? v : def);
  const fresh = raw.rev !== REV;
  if (fresh) {
    // Dřívější výchozí kilometr platil za volbu, jen když si ho někdo nechal; teď je cíl
    // být tam co nejdřív, i pěšky.
    if (raw.maxMeters === 1000) delete raw.maxMeters;
    delete raw.steps;
    delete raw.stepsExtraMin;
  }
  return {
    speed: num(raw.speed, DEFAULT_PREFS.speed),
    maxMeters: num(raw.maxMeters, DEFAULT_PREFS.maxMeters),
    slackSec: typeof raw.slackSec === 'number' && raw.slackSec >= 0 ? raw.slackSec : DEFAULT_PREFS.slackSec,
    wheelchair: raw.wheelchair === true,
    banned: Array.isArray(raw.banned) ? raw.banned : [],
    theme: raw.theme === 'light' || raw.theme === 'dark' ? raw.theme : 'auto',
    steps: raw.steps ?? DEFAULT_PREFS.steps,
    stepsExtraMin: typeof raw.stepsExtraMin === 'number' && raw.stepsExtraMin >= 0 ? raw.stepsExtraMin : DEFAULT_PREFS.stepsExtraMin,
    pinned: Array.isArray(raw.pinned) ? raw.pinned.filter(isPlace) : [],
    recents: Array.isArray(raw.recents) ? raw.recents.filter(isPlace).slice(0, RECENTS) : [],
    rev: REV,
  };
}

export function savePrefs(prefs: Prefs, store: Store = localStorage): void {
  try {
    store.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Anonymní okno nebo plné úložiště: appka funguje dál bez ukládání.
  }
}

export function samePlace(a: PlaceRef, b: PlaceRef): boolean {
  return Math.abs(a.lat - b.lat) < 1e-4 && Math.abs(a.lng - b.lng) < 1e-4;
}

export function remember(prefs: Prefs, place: PlaceRef): void {
  if (prefs.pinned.some((p) => samePlace(p, place))) return;
  prefs.recents = [place, ...prefs.recents.filter((p) => !samePlace(p, place))].slice(0, RECENTS);
}

export function togglePinned(prefs: Prefs, place: PlaceRef): boolean {
  const had = prefs.pinned.some((p) => samePlace(p, place));
  prefs.pinned = had ? prefs.pinned.filter((p) => !samePlace(p, place)) : [...prefs.pinned, place];
  if (!had) prefs.recents = prefs.recents.filter((p) => !samePlace(p, place));
  return !had;
}
