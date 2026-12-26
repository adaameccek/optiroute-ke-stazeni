/**
 * Bariéra „voda" pro pěší model: hladina pražských řek + místa, kudy se přes
 * ně SMÍ přejít pěšky.
 *
 * Proč: docházka na zastávku se počítá vzdušnou čarou, což v Praze lže -
 * řeka dělí město a přejít se dá jen po mostě. Naměřeno na skutečných pěších
 * trasách: přechod Vltavy stojí 1,4x až 2,6x víc než vzdušná čára.
 *
 * DVĚ PASTI, na které tenhle skript doplatil:
 *
 * 1. Rozhoduje JEDNOTLIVÝ way, ne most jako celek. Jeden fyzický most je
 *    v OSM 2 až 8 paralelních ways (vozovka, chodníky, cyklostezka, koleje)
 *    a u Barrandovského i Lahovického mostu je vozovka pro pěší zakázaná,
 *    zatímco přilehlá lávka průchodná je.
 *
 * 2. BARIÉRA A PŘECHODY MUSÍ POKRÝVAT TUTÉŽ VODU. Overpass u `around` vybere
 *    CELÝ polygon, kterého se okolí osy dotkne, takže dotaz na okolí Vltavy
 *    přitáhl i celou Berounku - jenže mosty se hledaly jen nad osou Vltavy.
 *    Berounka pak byla bariéra bez jediného přechodu a model posílal chodce
 *    přes půl Prahy: Černošice -> Hr Kazín vyšly na 11 140 m místo 1053 m.
 *    Proto jsou dnes osy dvě a na konci běží kontrola pokrytí, která takový
 *    stav neprojde.
 *
 * Spuštění: node scripts/build-water.mjs
 * Výstup:   src/data/water.json
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const BBOX = [49.94, 14.22, 50.18, 14.71];
const ENDPOINTY = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
/** Kus břehu dál než tohle od osy některé z našich řek do bariéry nepatří. */
const MAX_OD_OSY_KM = 0.5;
/** Nad tolik km od nejbližšího přechodu je bariéra nepoužitelná - skript to zastaví. */
const MAX_K_PRECHODU_KM = 6;

const DOTAZ = `[out:json][timeout:300];
way["waterway"="river"]["name"~"^(Vltava|Berounka)$"](${BBOX.join(',')})->.osa;
(
  way(around.osa:250)["natural"="water"]["water"="river"];
  relation(around.osa:250)["natural"="water"]["water"="river"];
)->.hladina;
(
  way(around.osa:5)["bridge"]["bridge"!="no"]["highway"];
  way(around.osa:5)["bridge"]["bridge"!="no"]["railway"];
)->.mosty;
way(around.osa:30)["man_made"="bridge"]->.obrysy;
(
  way.mosty["highway"]
      ["highway"!~"^(motorway|motorway_link|trunk|trunk_link|construction|proposed|raceway|busway|bus_guideway)$"]
      ["foot"!~"^(no|private|discouraged|use_sidepath)$"]
      ["access"!~"^(no|private)$"];
  way.mosty["highway"]["foot"~"^(yes|designated|permissive)$"];
)->.pesi;
.osa      out geom(${BBOX.join(',')});
.hladina  out geom(${BBOX.join(',')});
.mosty    out geom(${BBOX.join(',')});
.obrysy   out geom(${BBOX.join(',')});
.pesi     out ids;`;

function metry(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const t = (x) => (x * Math.PI) / 180;
  const dLat = t(lat2 - lat1);
  const dLng = t(lng2 - lng1);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(t(lat1)) * Math.cos(t(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

/** Overpass vrací „server je zaneprázdněn" jako HTML se stavem 200, proto se testuje obsah. */
function stahni() {
  for (let pokus = 1; pokus <= 6; pokus++) {
    const endpoint = ENDPOINTY[(pokus - 1) % ENDPOINTY.length];
    process.stdout.write(`pokus ${pokus}/6 (${new URL(endpoint).host})… `);
    try {
      const out = execFileSync(
        'curl',
        ['-s', '--max-time', '300', '-H', 'User-Agent: OptiRoute/1.0 (water barrier builder)',
          '--data-urlencode', 'data=' + DOTAZ, endpoint],
        { maxBuffer: 128 * 1024 * 1024, encoding: 'utf8' },
      );
      if (out.includes('"elements"')) {
        const j = JSON.parse(out);
        console.log(`OK, ${j.elements.length} prvků`);
        return j;
      }
      console.log('server zaneprázdněn');
    } catch (e) {
      console.log('chyba: ' + e.message.split('\n')[0]);
    }
    if (pokus < 6) execFileSync('sleep', ['8']);
  }
  throw new Error('Overpass nedal odpověď ani na šestý pokus - zkus to za chvíli znovu.');
}

/**
 * `out geom(bbox)` nahradí body mimo výřez hodnotou null, takže obrys není
 * souvislý. Slepit ho přes díru nesmíme - vznikla by falešná úsečka napříč
 * mapou, která by pěším zablokovala půl Prahy. Dělíme na souvislé kusy.
 */
function kusyBezDer(g) {
  const out = [];
  let akt = [];
  for (const b of g ?? []) {
    if (b && Number.isFinite(b.lat) && Number.isFinite(b.lon)) akt.push([b.lat, b.lon]);
    else { if (akt.length > 1) out.push(akt); akt = []; }
  }
  if (akt.length > 1) out.push(akt);
  return out;
}

function stredGeometrie(g) {
  const b = (g ?? []).filter((x) => x && Number.isFinite(x.lat) && Number.isFinite(x.lon));
  if (b.length === 0) return null;
  let lat = 0, lng = 0;
  for (const p of b) { lat += p.lat; lng += p.lon; }
  return [lat / b.length, lng / b.length];
}

const data = stahni();
const el = data.elements;

// 1) Osy řek - slouží k ořezu bariéry, ať v ní neskončí cizí tok bez mostů.
const osyBody = [];
for (const e of el) {
  if (e.type === 'way' && e.tags?.waterway === 'river') {
    for (const kus of kusyBezDer(e.geometry)) osyBody.push(...kus);
  }
}
if (osyBody.length === 0) throw new Error('Overpass nevrátil osu žádné řeky - dotaz nebo data se změnily.');

// 2) Hladina: ways mají geometry, multipolygonové relace members[].geometry.
const obrysyVody = [];
for (const e of el) {
  if (e.type === 'way' && e.tags?.natural === 'water') {
    obrysyVody.push(...kusyBezDer(e.geometry));
  } else if (e.type === 'relation' && e.tags?.natural === 'water') {
    for (const m of e.members ?? []) obrysyVody.push(...kusyBezDer(m.geometry));
  }
}

// 3) Ořez bariéry na okolí os. Bez tohohle se dovnitř dostane celý cizí tok,
//    kterého se okolí osy jen dotklo - a ten pak nemá jediný přechod.
const blizkoOsy = (bod) => {
  for (const o of osyBody) {
    if (Math.abs(o[0] - bod[0]) > 0.01 || Math.abs(o[1] - bod[1]) > 0.015) continue;
    if (metry(bod[0], bod[1], o[0], o[1]) <= MAX_OD_OSY_KM * 1000) return true;
  }
  return false;
};
const predOrezem = obrysyVody.length;
const orezane = obrysyVody.filter((kus) => kus.some(blizkoOsy));

// 4) Pěší mosty: `out ids` na konci = prvky bez tagů i bez geometrie.
const pesiIds = new Set(el.filter((e) => e.type === 'way' && !e.tags && !e.geometry).map((e) => e.id));
const obrysyMostu = el
  .filter((e) => e.tags?.man_made === 'bridge' && e.tags?.name && Array.isArray(e.geometry))
  .map((e) => ({ nazev: e.tags.name, stred: stredGeometrie(e.geometry) }))
  .filter((o) => o.stred);

const prechody = [];
for (const e of el) {
  if (e.type !== 'way' || !pesiIds.has(e.id) || !Array.isArray(e.geometry) || e.geometry.length < 2) continue;
  const stred = stredGeometrie(e.geometry);
  if (!stred) continue;
  const [lat, lng] = stred;
  const g = e.geometry.filter((x) => x && Number.isFinite(x.lat));
  if (g.length < 2) continue;
  let nazev = e.tags?.name ?? null;
  if (!nazev) {
    // Metricky, ne ve stupních: 0,006° na délce je v Praze 430 m, ale na
    // šířce 667 m, takže euklidovské stupně přiřadily mostu Legií jméno
    // „Karlův most". Raději žádné jméno než cizí.
    let nej = Infinity;
    let kandidat = null;
    for (const o of obrysyMostu) {
      const d = metry(lat, lng, o.stred[0], o.stred[1]);
      if (d < nej) { nej = d; kandidat = o.nazev; }
    }
    nazev = nej <= 200 ? kandidat : null;
  }
  prechody.push({ lat, lng, nazev, konceA: [g[0].lat, g[0].lon], konceB: [g[g.length - 1].lat, g[g.length - 1].lon] });
}

// Paralelní ways jednoho mostu splynou do jednoho přechodu.
const slouceno = [];
for (const p of prechody.sort((a, b) => a.lat - b.lat)) {
  const blizky = slouceno.find((q) => metry(q.lat, q.lng, p.lat, p.lng) < 130);
  if (blizky) { if (!blizky.nazev && p.nazev) blizky.nazev = p.nazev; continue; }
  slouceno.push({ ...p });
}

// Body se NEZJEDNODUŠUJÍ. Zkoušel jsem to (Douglas-Peucker, tolerance 2 až
// 40 m) a bariéra se tím rozbila: ze šesti měřených přechodů přes Vltavu jich
// tři přestaly být detekované úplně, ne jen nepřesně. Úspora přitom žádná -
// syrové body jsou po zaokrouhlení na 5 desetinných míst (~1 m) menší soubor
// než už nasazené pid-metro-osm.json.
const hladina = orezane
  .map((r) => r.map(([a, b]) => [Number(a.toFixed(5)), Number(b.toFixed(5))]))
  .filter((r) => r.length > 1);

// 5) KONTROLA POKRYTÍ. Kus bariéry, ke kterému není v rozumné vzdálenosti
//    přechod, znamená, že model pošle chodce na druhý konec Prahy. Přesně
//    tohle se stalo Berounce, a přesně tohle nesmí projít.
const konce = slouceno.flatMap((p) => [p.konceA, p.konceB]);
let nejhorsi = { km: 0, bod: null };
for (const kus of hladina) {
  for (const bod of kus) {
    let nej = Infinity;
    for (const k of konce) {
      const d = metry(bod[0], bod[1], k[0], k[1]);
      if (d < nej) nej = d;
    }
    if (nej / 1000 > nejhorsi.km) nejhorsi = { km: nej / 1000, bod };
  }
}

const vystup = {
  generatedFrom: 'OpenStreetMap přes Overpass API (hladina Vltavy a Berounky; pěší mosty per-way)',
  generatedAt: new Date().toISOString(),
  bbox: BBOX,
  hladina,
  prechody: slouceno.map((p) => ({
    a: p.konceA.map((x) => Number(x.toFixed(5))),
    b: p.konceB.map((x) => Number(x.toFixed(5))),
    ...(p.nazev ? { nazev: p.nazev } : {}),
  })),
};

const bodu = hladina.reduce((s, r) => s + r.length, 0);
console.log(`osy řek: ${osyBody.length} bodů`);
console.log(`hladina: ${hladina.length} obrysů (z ${predOrezem}, ořez ${MAX_OD_OSY_KM} km od osy), ${bodu} bodů`);
console.log(`pěší přechody: ${vystup.prechody.length}`);
for (const p of vystup.prechody) console.log(`  ${(p.nazev ?? '(bez názvu)').padEnd(20)} ${p.a.join(', ')}`);
console.log(`nejvzdálenější bod bariéry od přechodu: ${nejhorsi.km.toFixed(2)} km ${nejhorsi.bod ? `(${nejhorsi.bod.join(', ')})` : ''}`);

if (nejhorsi.km > MAX_K_PRECHODU_KM) {
  throw new Error(
    `Bariéra sahá ${nejhorsi.km.toFixed(1)} km od nejbližšího pěšího přechodu ` +
    `(bod ${nejhorsi.bod?.join(', ')}). To znamená vodu, přes kterou model nemá kudy přejít, ` +
    `a chodec by se posílal přes půl Prahy. Buď doplň osu té řeky do dotazu (ať se najdou ` +
    `její mosty), nebo ji z bariéry vyřaď. Soubor NEBYL zapsán.`,
  );
}

writeFileSync('src/data/water.json', JSON.stringify(vystup), 'utf8');
console.log('zapsáno do src/data/water.json');
