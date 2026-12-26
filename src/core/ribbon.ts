/**
 * Proužek cesty: úseky spojení (chůze, jízda, čekání) v poměru k času a jejich
 * umístění na ose společné všem nabídnutým spojením, aby šlo na první pohled
 * vidět, které vyráží dřív a které je dřív v cíli.
 */
import type { JourneyView, RideView } from './view';

export type Segment =
  | { kind: 'ride'; sec: number; ride: RideView }
  | { kind: 'walk' | 'wait'; sec: number };

/** Chvilka kratší než tohle se nekreslí, jen by dělala šum. */
const MIN_SEC = 45;

export function segments(journey: JourneyView): Segment[] {
  const out: Segment[] = [];
  let at = journey.depart;
  for (const leg of journey.legs) {
    if (leg.dep - at >= MIN_SEC) out.push({ kind: 'wait', sec: leg.dep - at });
    if (leg.kind === 'ride') out.push({ kind: 'ride', sec: leg.arr - leg.dep, ride: leg });
    else if (leg.arr - leg.dep >= MIN_SEC) out.push({ kind: 'walk', sec: leg.arr - leg.dep });
    at = leg.arr;
  }
  return out;
}

/** Kolikrát smí být osa delší než nejdelší spojení, než ji přestaneme sdílet. */
const MAX_STRETCH = 2.2;

export interface Placement {
  /** Procenta šířky karty. */
  left: number;
  width: number;
}

export function sharedAxis(journeys: JourneyView[]): (j: JourneyView) => Placement {
  if (!journeys.length) return () => ({ left: 0, width: 100 });
  const start = Math.min(...journeys.map((j) => j.depart));
  const span = Math.max(1, Math.max(...journeys.map((j) => j.arrive)) - start);
  const longest = Math.max(1, ...journeys.map((j) => j.arrive - j.depart));
  // Spoje po hodině (noc, příměstské) by se na společné ose smrskly na tečky.
  if (span > longest * MAX_STRETCH) return (j) => ({ left: 0, width: ((j.arrive - j.depart) / longest) * 100 });
  return (j) => ({ left: ((j.depart - start) / span) * 100, width: ((j.arrive - j.depart) / span) * 100 });
}
