/**
 * Chůze k zastávkám: odhad z workeru se zpřesní skutečnými pěšími vzdálenostmi,
 * aby plán nepočítal s cestou přes koleje nebo skrz plot.
 */
import type { LatLng } from '../core/types';
import type { AccessCandidate } from '../worker/protocol';

/** Zpřesňují se jen nejbližší zastávky; vzdálenější server počítá dlouho. */
export const REFINE_LIMIT = 30;

export type DistanceSource = (from: LatLng, to: LatLng[]) => Promise<Array<number | null> | null>;

/**
 * Přepočítá metry a sekundy podle skutečných vzdáleností. Kde server vzdálenost
 * nezná, nebo se rozchází s realitou (kratší než vzdušná čára), zůstane odhad.
 */
export function applyDistances(
  list: AccessCandidate[],
  meters: Array<number | null>,
  speed: number,
  maxMeters: number,
): AccessCandidate[] {
  const out = list.map((a, i) => {
    const real = meters[i];
    // Vlastní nástupiště vybrané zastávky (0 m) se nepřepočítává.
    if (a.meters === 0 || real === null || real === undefined || real < a.meters / 2.5) return a;
    return { ...a, meters: Math.round(real), sec: Math.round(real / speed + a.depthSec) };
  });
  const near = out.filter((a) => a.meters <= maxMeters * 1.5);
  return (near.length >= 3 ? near : out).sort((x, y) => x.sec - y.sec);
}

export async function refineAccess(
  place: LatLng,
  list: AccessCandidate[],
  speed: number,
  maxMeters: number,
  distances: DistanceSource,
): Promise<AccessCandidate[]> {
  const meters = await distances(place, list.slice(0, REFINE_LIMIT));
  return meters ? applyDistances(list, meters, speed, maxMeters) : list;
}
