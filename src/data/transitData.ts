/**
 * Líné načítání velkých transit datasetů (dveře/vagón + kroky, schémata stanic,
 * tvary linek). Dynamickým importem - NEbundlují se do hlavního JS, takže první
 * načtení appky je svižné i na mobilu. Sync gettery vrací null, dokud data
 * nedorazí; po načtení se zavolají `onTransitDataReady` callbacky (UI se
 * dorenderuje). Featury nad těmito daty se do té doby prostě nezobrazí - appka
 * jede normálně (graceful degradace).
 */
import { nastavVodu, water } from '../core/water';

let metroExits: unknown = null;
let metroOsm: unknown = null;
let networkShapes: unknown = null;
let landmarks: unknown = null;
let loadPromise: Promise<void> | null = null;
let loadAttempts = 0;
const MAX_LOAD_ATTEMPTS = 4;
const readyCbs: Array<() => void> = [];

export function getMetroExits(): unknown {
  return metroExits;
}
export function getMetroOsm(): unknown {
  return metroOsm;
}
export function getNetworkShapes(): unknown {
  return networkShapes;
}
/** Ručně sbíraná orientace na peronu (sloupy/koše…) - viz docs/DATA-SBER-PERON.md. */
export function getLandmarks(): unknown {
  return landmarks;
}

/** Zavolá cb, až jsou data načtená (hned, pokud už jsou). */
export function onTransitDataReady(cb: () => void): void {
  if (metroExits) cb();
  else readyCbs.push(cb);
}

/** Spustí (jednou) načtení všech datasetů. Vrací promise - kvůli testům. */
export function ensureTransitData(): Promise<void> {
  if (loadPromise) return loadPromise;
  loadPromise = Promise.all([
    import('./exits/pid-metro.json'),
    import('./exits/pid-metro-osm.json'),
    import('./network-shapes.json'),
    import('./exits/pid-metro-landmarks.json'),
    import('./water.json'),
  ])
    .then(([a, b, c, d, e]) => {
      metroExits = (a as { default: unknown }).default ?? a;
      metroOsm = (b as { default: unknown }).default ?? b;
      networkShapes = (c as { default: unknown }).default ?? c;
      landmarks = (d as { default: unknown }).default ?? d;
      // Voda v cestě pěšímu. Dokud data nedorazí, počítá appka vzdušnou
      // čarou jako dřív - stejná graceful degradace jako u ostatních vrstev.
      nastavVodu(water(((e as { default?: unknown }).default ?? e) as Parameters<typeof water>[0]));
      loadAttempts = 0;
      for (const cb of readyCbs.splice(0)) {
        // Izolovaně - výjimka z jednoho callbacku nesmí přeskočit ostatní
        // ani tiše zmizet v catch určeném pro selhání importů.
        try {
          cb();
        } catch (e) {
          console.error('Ready callback transit dat selhal:', e);
        }
      }
    })
    .catch(() => {
      // Data se nenačetla (typicky stará záložka po redeployi). readyCbs
      // NEVYPRÁZDNÍME - zůstanou ve frontě a spustí se, až retry uspěje.
      loadPromise = null;
      loadAttempts += 1;
      if (loadAttempts < MAX_LOAD_ATTEMPTS) {
        // Exponenciální backoff; retry sám zavolá ensureTransitData znovu.
        setTimeout(() => void ensureTransitData(), 1000 * loadAttempts * loadAttempts);
      } else {
        console.error('Načtení transit dat selhalo i po opakování; featury nad nimi zůstanou skryté.');
      }
    });
  return loadPromise;
}
