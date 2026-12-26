# Ruční sběr dat pro „maximální přesnost" na peronu (sloupy / koše / lavičky)

> Kdy to potřebuješ: appka už z **PID GTFS** (vůz + výstup + cedule + kroky) a z **OpenStreetMap**
> (schéma nástupiště, výstupy, eskalátory, výtahy, koše) umí skoro všechno. Co v **žádných**
> otevřených datech není, je „**mezi kterými sloupy / u kterého koše / u které lavičky stát**",
> aby po zastavení soupravy byl člověk přesně u správných dveří. Tuhle poslední přesnost vyplní
> jen ruční sběr. Tenhle dokument říká **jaká data sbírat a jak**.

## Prověřeno 19. 8. 2026: data ruční sběr NENAHRADÍ (a proč)

Otázka zněla: nejdou orientační body získat z půdorysů nebo z online zdrojů, místo chození
po stanicích? Prošly se čtyři nezávislé zdroje. **Odpověď je ne**, ale průzkum posunul plán,
takže tady zůstává, ať se nedělá znovu.

| Zdroj | Co z toho je | Použitelné |
|---|---|---|
| OpenStreetMap, peronová úroveň | 29 prvků na 7 stanicích z 58; **sloupů v celém metru 0** (ověřeno plošně) | ne |
| „Plánky stanic" od DPP | pouliční mapka okolí, jen povrch, vypálený copyright, **bez otevřené licence** | ne, ani použít nesmíme |
| Schéma přestupního uzlu (ROPID) | vektorové PDF, ale kreslí zase jen povrch | ne |
| Golemio API | prošly 4 OpenAPI specifikace, žádný endpoint o vnitřku stanic | ne |
| **PID GTFS (už používáme)** | 250 nástupních míst, 1522 hran chodeb, 336 vchodů, `levels.txt` | **ano, a je toho víc, než se čekalo** |

**Past, do které nespadnout:** naivní dotaz „co je do 60 m od stanice" vrátí v Praze 313 laviček,
jenže Overpass měří vodorovně, takže lavičky z parku NAD raženým tunelem vyjdou jako 0 m.
Jiřího z Poděbrad má takhle 22 „laviček u perónu", všechny jsou na náměstí nahoře. U 68 % prvků
do 15 m od perónu chybí `level` úplně, takže se ani nedá rozhodnout, kde jsou. Automatický import
POI z OSM proto nedělat.

### Co z toho plyne pro sběr

1. **Neobcházet 58 stanic.** Nejdřív na dvou třech stanicích změřit ODCHYLKU: kde model říká
   vůz 3 a kde reálně zastaví dveře. Teprve to řekne, jestli je ruční sběr vůbec potřeba.
2. Pokud potřeba je, omezit ho na 5 až 8 přestupních uzlů (Můstek, Muzeum, Florenc, Anděl,
   hlavní nádraží) a sbírat jednu dvě kotvy na nástupní místo, ne kompletní inventář.
3. Zbytek sítě nechat běžet na GTFS modelu.

### Dvě věci ověřené proti našim datům (agentům se nevěří naslepo)

- Varování „import ztrácí Floru kvůli chybějícímu záznamu v `route_stops.txt`" se nás **netýká**:
  ten soubor vůbec nepoužíváme a Flora v `pid-metro.json` je (58/58 stanic).
- „U 43 % nástupišť je jen jeden vůz, featuru tam schovat" - **NEDĚLAT**. Číslo sedí
  (52 ze 122 kolejí), ale doporučení vozu tam falešné není: GTFS říká, že nástupní místo
  napojené na ten výstup patří právě tomu vozu. Co se u nich vynechává, je POLOHA ve vlaku
  (vepředu/uprostřed/vzadu), a to už `boarding.ts` dělá.

### Hotovo 19. 8. 2026: bezbariérový výstup

Dřív se u každého výstupu držela jen NEJRYCHLEJŠÍ cesta, a ta vede po eskalátoru. Appka
přitom nabízí filtr „jen bezbariérové trasy", takže si člověk vyžádal trasu bez schodů
a pak dostal radu jít po eskalátoru.

`build-metro-exits.mjs` teď počítá druhou Dijkstru jen po hranách, kudy projede vozík
(chodba, travelator, výtah, turnikety - schody a eskalátor ne), a ukládá ji jako
`stepFree` u výstupu. Čísla z ostrého feedu:

| | |
|---|---:|
| výstupů celkem | 724 |
| s bezbariérovou variantou | **192 (27 %)** |
| jen po schodech nebo eskalátoru | 532 |
| bezbariérová chce jiný vůz | 22 |
| zdržení oproti nejrychlejší | medián 25 s, max 150 s |

**Pozor na výklad čísel:** 29 stanic z 58 nemá v datech ani jeden krok `elevator`, ale
neznamená to, že výtah nemají (Nemocnice Motol, Letňany i Rajská zahrada ho mají) - jen
jím nevede nejrychlejší cesta k žádnému výstupu.

Druhá polovina featury je umět říct, že to nejde: u zbylých 73 % výstupů se rada nezamlčí,
ale označí větou „Bezbariérová cesta ven tu podle dat není".

---

## Co už NEmusíš sbírat (máme z dat)

- **PID GTFS pathways:** který vůz je nejblíž kterému výstupu, výstupy s cedulemi (`signposted_as`),
  eskalátory/schody/výtahy + časy → z toho jede „Nastupte do X. vozu… kudy ven: …".
- **OpenStreetMap:** geometrie nástupiště, výstupy, eskalátory, výtahy, **koše** (pozice) → schéma stanice.
- **Sloupy** ale v OSM **nejsou** (ověřeno na Anděl/Můstek/Hloubětín = 0). Ty musí přijít ručně.

## Formát dat - soubor `src/data/exits/pid-metro-landmarks.json`

Pole `records`, jeden záznam = **jedna kombinace linka + směr + stanice + cíl (výstup/přestup)**.
Opačný směr = **nový záznam** (čelo soupravy je jinde → sloupy se počítají z druhé strany).

| Pole | Význam | Příklad |
|---|---|---|
| `schema` | verze formátu | `optiroute.platform-landmarks/v1` |
| `id` | stabilní klíč (kebab: linka-směr-stanice-výstup-vůz-dveře) | `A-hostivar-mustek-vaclavske-nam-v3-d2` |
| `line` | linka jako v GTFS (`A/B/C`, u vlaku číslo S) | `A` |
| `vehicleType` | `metro` \| `rail` | `metro` |
| `directionHeadsign` | směr = cílová stanice (jak svítí na čele / GTFS `trip_headsign`) - určuje, kde je 1. vůz | `Depo Hostivař` |
| `station` | název stanice | `Můstek` |
| `stationId` | **U metra vždy GTFS stop_id nástupiště** - protisměrné koleje jsou ~4 m od sebe a vozy se číslují zrcadlově, takže `[lat, lon]` směr nerozliší (souřadnice jen nouzově u vlaků) | `U306Z101P` |
| `targetExit` | k čemu bod optimalizuje: výstup (název z cedule) nebo přestup | `výstup Václavské náměstí` |
| `targetType` | `exit` \| `transfer` | `exit` |
| `transferLine` | jen u `transfer`: na jakou linku | `null` |
| `carNumber` | cílový vůz **od čela ve směru jízdy** (1 = první) | `3` |
| `carCount` | počet vozů soupravy (Praha metro obvykle 5) | `5` |
| `doorInCar` | které dveře v rámci vozu od čela (1..N), nebo `null` = celý vůz stačí | `2` |
| `landmarkType` | `sloup` \| `kos` \| `lavicka` \| `infotabule` \| `napis` \| `obklad` \| `schodiste` \| `eskalator` \| `vytah` \| `znaceni-na-zemi` \| `jine` | `sloup` |
| `landmarkRef` | **nejdůležitější** - jak bod poznáš bez měření: číslo sloupu **a odkud počítat**, text tabule, barva/popis | `4.-5. sloup od čela nástupiště (čelo = směr jízdy)` |
| `landmarkSide` | vůči bodu: `u-bodu` \| `mezi-body` \| `pred-bodem` \| `za-bodem` (před/za ve směru jízdy) | `mezi-body` |
| `platformSide` | `ostrovni` \| `vlevo-po-smeru` \| `vpravo-po-smeru` | `ostrovni` |
| `note` | lidská věta (co appka řekne): „dveře přesně proti reklamě", „koš hned za eskalátorem" | viz níže |
| `photoUrl` | URL fotky peronu (Blob/hosting), foceno po směru jízdy, nebo `null` | `https://blob…/…jpg` |
| `confidence` | `verified` (opakovaně ověřeno) \| `single` (jednou) \| `guess` (odhad z fotky) | `single` |
| `capturedAt` | ISO datum (kvůli stárnutí - přestavby, změny značení) | `2026-07-13` |
| `capturedBy` | kdo sbíral (iniciály) | `AH` |

### Ukázka záznamu

```json
{
  "schema": "optiroute.platform-landmarks/v1",
  "records": [
    {
      "id": "A-hostivar-mustek-vaclavske-nam-v3-d2",
      "line": "A", "vehicleType": "metro", "directionHeadsign": "Depo Hostivař",
      "station": "Můstek", "stationId": "U306Z101P",
      "targetExit": "výstup Václavské náměstí", "targetType": "exit", "transferLine": null,
      "carNumber": 3, "carCount": 5, "doorInCar": 2,
      "landmarkType": "sloup",
      "landmarkRef": "4.-5. sloup od čela nástupiště (čelo = ve směru jízdy)",
      "landmarkSide": "mezi-body", "platformSide": "ostrovni",
      "note": "Mezi 4. a 5. sloupem stojí koš - postav se vedle něj, dveře 2. vagonu zastaví přímo před tebou.",
      "photoUrl": null, "confidence": "single", "capturedAt": "2026-07-13", "capturedBy": "AH"
    }
  ]
}
```

**Runtime je HOTOVÝ a zapojený** (`src/core/boarding.ts` → `matchLandmark`/`landmarkFor`,
zobrazení v detailu trasy jako „📍 Kde stát: …"). Join běží přes `stationId`
(= GTFS stop_id nástupiště, např. `U306Z101P` - appka ho zná jako platformId; nebo `[lat, lng]`
do ~60 m) + `carNumber` + `targetType`. Stačí tedy **přidat záznamy do
`src/data/exits/pid-metro-landmarks.json`** a nasadit - nic dalšího se programovat nemusí.
**Chybějící záznam = featura #2 běží beze změny.**

## Jak sbírat (telefonem, za běžné jízdy, bez měření)

**Příprava (jednou):** poznámková appka nebo sdílený JSON/Sheet se sloupci = pole výše, vždy stejné pořadí.

> **Zkratka:** detail trasy v appce u každého metro úseku ukazuje **stop_id koleje** a tlačítko
> **„📋 šablona sběru"** - zkopíruje předvyplněný JSON záznam (linka, stanice, stop_id, vůz,
> cíl, dnešní datum). Na peronu pak doplníš jen `directionHeadsign`, orientační bod a `note`.

**Na nástupišti, když čekáš (5-10 s):**
1. Zapiš hlavičku: linka, směr (co svítí na čele / na tabuli odjezdů), stanice, kam chceš dojet v cíli (výstup/přestup). To je join key.
2. Urči **čelo soupravy** = strana, kam vlak odjíždí. „1. vůz" = ten, co přijede z tunelu jako první ve směru jízdy. Poznač `platformSide` (ostrovní / boční peron).
3. **Foto 1 „kde stojím":** vyfoť peron **podél kolejí ve směru jízdy** tak, ať je na fotce orientační bod (sloup/koš/tabule) i kraj nástupiště.

**Když vlak zastaví (klíčové, 3 s):**
4. Které **dveře** zastavily přímo před tebou → spočítej vůz od čela: „3. vůz z 5, 2. dveře" → `carNumber`, `carCount`, `doorInCar`.
5. Nejbližší **pevný bod** → `landmarkType` + `landmarkRef`: sloupy **vždy počítej od čela** (a napiš odkud!), koš/lavičku popiš slovy, tabuli/nápis opiš doslovně. `landmarkSide` = u / mezi / před / za bodem.

**Po rozjezdu (v klidu, 30 s):**
6. Dopiš `note` lidskou větou (to appka řekne uživateli), nastav `confidence`, `capturedAt`, `capturedBy`. Fotku nahraj později hromadně a dopiš `photoUrl`.

**Zásady přesnosti:**
- Sloupy **vždy od jednoho konce** (čelo ve směru jízdy) a do `landmarkRef` napiš odkud - jinak je číslo k ničemu.
- Jeden záznam = jedna kombinace linka+směr+stanice+cíl. Opačný směr = nový záznam.
- Sbírej hlavně **velké/přestupní stanice s víc výstupy**; malé s jedním výstupem přeskoč (tam stačí featura #2).

---

## Jak sbírané záznamy dostat do appky (validace + sloučení)

**Needituj `pid-metro-landmarks.json` ručně** - snadno se rozbije JSON nebo prohodí pole. Použij skript, který data napřed zvaliduje:

1. Každý záznam (z tlačítka „šablona sběru", s doplněnými poli - hlavně `landmarkRef` a `note`, žádné zbylé „DOPLŇ:") vlož do souboru **`docs/landmarks-inbox.json`** jako prvek JSON pole:
   ```json
   [
     { "id": "a-smer-mustek-v1", "line": "A", "station": "Můstek", "stationId": "U306Z101P",
       "targetType": "exit", "carNumber": 1, "landmarkRef": "4.-5. sloup od čela",
       "note": "Stůj u 4. sloupu od čela soupravy.", "confidence": "single" }
   ]
   ```
2. Spusť:
   ```bash
   npm run landmarks:add
   ```
   Skript **zvaliduje** (odchytí nedoplněné „DOPLŇ:", chybějící pole, špatný vůz/typ, neplatnou `confidence`), **odstraní duplicity** podle `id` a **sloučí** do `pid-metro-landmarks.json`. Když je něco špatně, **nic nezapíše** a vypíše přesně proč.
3. Zkontroluj `git diff`, spusť `npm test`, pak commit + `npm run deploy`.

Kontrola dat kdykoli bez přidávání:
```bash
npm run landmarks:validate
```

Runtime je odolný: záznam s chybějícím/špatným polem se při zobrazení jen přeskočí (appka nespadne) - ale skript ho odchytí dřív, než se vůbec dostane do repa. Po sloučení a commitu `docs/landmarks-inbox.json` zase vyprázdni na `[]`.
