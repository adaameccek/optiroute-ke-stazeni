/**
 * Voda v cestě pěšímu.
 *
 * Docházka na zastávku se počítá vzdušnou čarou, což v Praze lže: Vltava dělí
 * město na dvě půlky a přejít se dá jen po mostě. Naměřeno na skutečných
 * pěších trasách (OSRM): přechod řeky stojí 1,4x až 2,6x víc, než kolik ukazuje
 * vzdušná čára - u Sedlce a Podbaby 396 m proti 1028 m.
 *
 * Model je záměrně hrubý, protože přesnou pěší trasu umí routovací služba a tu
 * nelze volat pro desítky kandidátních zastávek při každém přepočtu:
 *  - bariéra je BŘEHOVÁ ČÁRA z OSM (`src/data/water.json`), ne osa řeky -
 *    osa neřeší boční ramena u ostrovů,
 *  - na druhý břeh se jde přes nejbližší PĚŠKY PRŮCHODNÝ přechod, takže délka
 *    je |A->most| + |most->B|,
 *  - když žádný přechod není, cesta neexistuje (`Infinity`).
 */
import { haversineKm } from './geo';
import type { LatLng } from './types';

export interface WaterData {
  /** Břehové čáry; každá položka je jeden souvislý kus (ne uzavřený polygon). */
  hladina: LatLng[][];
  /**
   * Místa, kudy se přes vodu SMÍ přejít pěšky (mosty a lávky, ne dálnice ani
   * koleje). Každý přechod nese OBA konce, tedy přistání na obou březích:
   * ke středu mostu se taky nedá dojít suchou nohou, takže objížďka přes
   * jediný bod uprostřed skoro nic nepřidala.
   */
  prechody: Array<{ a: LatLng; b: LatLng }>;
}

/**
 * Kratší úsek než tohle bereme jako olíznutí břehu v zákrutu, ne přechod řeky.
 * Bez toho by zastávka na náplavce nutila obcházet přes most kvůli pár metrům.
 */
const MIN_PREKROCENI_KM = 0.03;

/**
 * Parametr t ∈ (0,1) průsečíku úsečky p1p2 s úsečkou p3p4, nebo null.
 * Na měřítku města počítáme rovinně - zakřivení Země je o řády pod přesností dat.
 */
export function prusecikT(p1: LatLng, p2: LatLng, p3: LatLng, p4: LatLng): number | null {
  const r = { lat: p2.lat - p1.lat, lng: p2.lng - p1.lng };
  const s = { lat: p4.lat - p3.lat, lng: p4.lng - p3.lng };
  const den = r.lng * s.lat - r.lat * s.lng;
  if (den === 0) return null; // rovnoběžné nebo degenerované
  const dx = { lat: p3.lat - p1.lat, lng: p3.lng - p1.lng };
  const t = (dx.lng * s.lat - dx.lat * s.lng) / den;
  const u = (dx.lng * r.lat - dx.lat * r.lng) / den;
  if (t <= 0 || t >= 1 || u <= 0 || u >= 1) return null;
  return t;
}

/** Průsečíky úsečky A->B s břehovou čárou, jako parametry t seřazené od A. */
function prusecikyBrehu(a: LatLng, b: LatLng, voda: WaterData): number[] {
  const ts: number[] = [];
  for (const [p, q] of segmentyVCeste(a, b, voda)) {
    const t = prusecikT(a, b, p, q);
    if (t !== null) ts.push(t);
  }
  return ts.sort((x, y) => x - y);
}

/** Jak dlouhý úsek cesty A->B měřitelně vede nad vodou (km). */
export function vodniUsekKm(a: LatLng, b: LatLng, voda: WaterData | null): number {
  if (!voda) return 0;
  const ts = prusecikyBrehu(a, b, voda);
  if (ts.length < 2) return 0;
  return (ts[ts.length - 1] - ts[0]) * haversineKm(a, b);
}

/**
 * Vede cesta A->B přes vodu?
 *
 * Dvě různá kritéria, protože měřit délku a rozhodnout „je to přechod" není
 * totéž:
 *  - LICHÝ počet průsečíků znamená, že konce leží na opačných stranách
 *    břehové čáry, tedy jeden z nich je ve vodě. Břehová čára je uzavřený
 *    obrys, takže parita rozhoduje bez ohledu na délku. V PID takové zastávky
 *    existují: „Jiráskovo náměstí" na Rašínově nábřeží leží v OSM 25 m uvnitř
 *    polygonu Vltavy, a dokud tenhle případ padal do „olíznutí břehu",
 *    chodilo se z ní přes řeku vzdušnou čarou.
 *  - SUDÝ počet je buď průchod skrz (dlouhý úsek nad vodou), nebo olíznutí
 *    zákrutu (pár metrů). Rozhoduje tedy délka, ať zastávka na náplavce
 *    nemusí obcházet přes most kvůli třem metrům.
 */
export function jeVodaVCeste(a: LatLng, b: LatLng, voda: WaterData | null): boolean {
  if (!voda) return false;
  const ts = prusecikyBrehu(a, b, voda);
  if (ts.length === 0) return false;
  if (ts.length % 2 === 1) return true;
  return (ts[ts.length - 1] - ts[0]) * haversineKm(a, b) > MIN_PREKROCENI_KM;
}
/**
 * Pěší vzdálenost v km s ohledem na vodu.
 *
 * Bez dat o vodě (nebo když voda v cestě není) vrací vzdušnou čáru, takže se
 * chování appky bez datového souboru vůbec nezmění. `Infinity` znamená
 * „pěšky se tam nedá" a volající takového kandidáta zahodí.
 */
export function pesiKm(a: LatLng, b: LatLng, voda: WaterData | null): number {
  const prima = haversineKm(a, b);
  if (!jeVodaVCeste(a, b, voda)) return prima;
  let nejlepsi = Infinity;
  for (const p of voda!.prechody) {
    const most = haversineKm(p.a, p.b);
    const pres = Math.min(
      haversineKm(a, p.a) + most + haversineKm(p.b, b),
      haversineKm(a, p.b) + most + haversineKm(p.a, b),
    );
    if (pres < nejlepsi) nejlepsi = pres;
  }
  return nejlepsi;
}

/** Načte vygenerovaná data do tvaru, se kterým počítá zbytek modulu. */
export function water(raw: {
  hladina: number[][][];
  prechody: Array<{ a: number[]; b: number[] }>;
}): WaterData {
  return {
    hladina: raw.hladina.map((r) => r.map(([lat, lng]) => ({ lat, lng }))),
    prechody: raw.prechody.map((p) => ({
      a: { lat: p.a[0], lng: p.a[1] },
      b: { lat: p.b[0], lng: p.b[1] },
    })),
  };
}

/* ------------------------------------------------------------------ */
/* Prostorový index                                                     */
/* ------------------------------------------------------------------ */

/**
 * Břehová čára má 4162 segmentů a pěší vzdálenost se počítá pro každou
 * kandidátní zastávku při každém přepočtu trasy. Bez indexu by to bylo
 * 4162 průsečíků na jeden dotaz, s tisíci zastávek tedy desítky milionů
 * testů. Mřížka to zúží na segmenty, které vůbec můžou být v cestě.
 *
 * Index se staví líně a drží u dat, ne globálně - volající tak nemusí nic
 * předávat navíc a testy si můžou podstrčit vlastní řeku.
 */
const BUNKA = 0.005; // ~550 m na šířku, ~360 m na délku v Praze

interface Mrizka {
  bunky: Map<string, Array<[LatLng, LatLng]>>;
}

const indexy = new WeakMap<WaterData, Mrizka>();

const klic = (i: number, j: number): string => `${i}|${j}`;

function mrizkaPro(voda: WaterData): Mrizka {
  const hotova = indexy.get(voda);
  if (hotova) return hotova;
  const bunky = new Map<string, Array<[LatLng, LatLng]>>();
  for (const breh of voda.hladina) {
    for (let k = 1; k < breh.length; k++) {
      const p = breh[k - 1];
      const q = breh[k];
      const i0 = Math.floor(Math.min(p.lat, q.lat) / BUNKA);
      const i1 = Math.floor(Math.max(p.lat, q.lat) / BUNKA);
      const j0 = Math.floor(Math.min(p.lng, q.lng) / BUNKA);
      const j1 = Math.floor(Math.max(p.lng, q.lng) / BUNKA);
      for (let i = i0; i <= i1; i++) {
        for (let j = j0; j <= j1; j++) {
          const kl = klic(i, j);
          let seznam = bunky.get(kl);
          if (!seznam) {
            seznam = [];
            bunky.set(kl, seznam);
          }
          seznam.push([p, q]);
        }
      }
    }
  }
  const m = { bunky };
  indexy.set(voda, m);
  return m;
}

/** Segmenty břehu, které můžou ležet v cestě z A do B. */
function segmentyVCeste(a: LatLng, b: LatLng, voda: WaterData): Array<[LatLng, LatLng]> {
  const m = mrizkaPro(voda);
  const i0 = Math.floor(Math.min(a.lat, b.lat) / BUNKA);
  const i1 = Math.floor(Math.max(a.lat, b.lat) / BUNKA);
  const j0 = Math.floor(Math.min(a.lng, b.lng) / BUNKA);
  const j1 = Math.floor(Math.max(a.lng, b.lng) / BUNKA);
  const out: Array<[LatLng, LatLng]> = [];
  const videno = new Set<Array<LatLng>>();
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      const seznam = m.bunky.get(klic(i, j));
      if (!seznam) continue;
      for (const s of seznam) {
        // Segment může ležet ve víc buňkách; duplicitní test by jen zdvojil
        // průsečík a rozhodil počítání „kolikrát se protíná".
        if (videno.has(s as unknown as Array<LatLng>)) continue;
        videno.add(s as unknown as Array<LatLng>);
        out.push(s);
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Aktivní data                                                         */
/* ------------------------------------------------------------------ */

/**
 * Data o vodě se stahují líně (viz `transitData.ts`), ale pěší vzdálenost se
 * počítá hluboko v plánovači, kam by se musela protáhnout tuctem parametrů
 * přes tři nezávislé kopie téhož výpočtu. Držíme je proto na jednom místě:
 * dokud nedorazí, appka počítá vzdušnou čarou jako dřív.
 */
let aktivni: WaterData | null = null;

export function nastavVodu(v: WaterData | null): void {
  aktivni = v;
}

export function aktivniVoda(): WaterData | null {
  return aktivni;
}

/**
 * Pěší vzdálenost s aktuálně načtenými daty o vodě.
 *
 * `limitKm` je předfiltr: voda vzdálenost jen prodlužuje, takže dvojice, která
 * už vzdušnou čarou limit překročí, se nemusí počítat vůbec. Bez toho by se
 * model volal pro všech 4609 zastávek při každém přepočtu místo pro pár desítek
 * kandidátů v dosahu.
 */
export function pesiKmVSiti(a: LatLng, b: LatLng, limitKm = Infinity): number {
  const prima = haversineKm(a, b);
  if (!aktivni || prima > limitKm) return prima;
  return pesiKm(a, b, aktivni);
}
