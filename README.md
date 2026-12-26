# OptiRoute: spojení po Praze

Jak se co nejrychleji a s co nejmenším čekáním dostat z A do B po Praze a okolí, pěšky
a MHD, podle skutečného jízdního řádu PID.

- kdy vyrazit (teď, v daný čas, nebo abych byl do kdy v cíli),
- proužek cesty u každého spojení, všechny na společné časové ose,
- do kterého vozu metra nastoupit a kudy ven,
- kam od cíle zpátky nejlíp dojít na zastávku,
- pro srovnání, za jak dlouho by to bylo pěšky, na kole nebo autem,
- hledání počítá s živým zpožděním a zrušenými spoji, varuje na přestup, ukazuje mimořádnosti
  a výluky PID,
- na mapě živě vozy (i metro) a v popisu, kolik zastávek vozu zbývá,
- **Víc kroků**: navrhne dojít dál na zastávku nebo vystoupit dřív (nebo jít rovnou pěšky),
  pokud tím dorazíte nejvýš o zvolený počet minut později, a řekne, co jede, kdyby navržený
  spoj ujel. Kroky jsou odhad z délky chůze, appka je neměří.

Všechny druhy PID: metro, tramvaje, autobusy, trolejbusy, vlaky, přívozy a lanovka.
Hledá se přímo v prohlížeči (RAPTOR ve web workeru), žádný vlastní server na hledání není.

## Spuštění

Potřebuje Node.js 20+ a Python 3.10+ (jen standardní knihovna).

```bash
npm install
npm run build:data
npm run dev
```

`build:data` stáhne oficiální jízdní řád PID (asi 48 MB) a sestaví z něj data na 14 dní do
`public/data`. Jízdní řád se mění denně, takže ho pro ostrý provoz spouštějte pravidelně
(cron, plánovač úloh) a výstup nasaďte s webem nebo ho servírujte na adrese `/data/`.

`npm run build` udělá hotový web do `dist/`, `npm test` pustí testy.

## Živá data

Funkce ve složce `api/` běží na Vercelu (Edge). V místním vývoji se nespouštějí, appka pak
ukazuje jen jízdní řád.

- `api/golemio.js`: zpoždění, zrušené spoje a polohy vozů. Potřebuje vlastní bezplatný klíč
  z [api.golemio.cz](https://api.golemio.cz) v proměnné prostředí `GOLEMIO_API_KEY`.
- `api/provoz.js`: mimořádnosti a výluky z veřejných RSS kanálů pid.cz, bez klíče.

## Co neumí

- Zpoždění v hledání platí jen pro cesty do tří hodin od teď a bere se dnešní stav vozu.
- Mimořádnosti hledání neřídí, jen varují.
- Skutečné pěší vzdálenosti a kreslení chůze závisí na veřejném serveru OSRM; když neodpovídá,
  appka počítá s vlastním odhadem.
- Mimořádnosti vede PID po linkách, takže nejde poznat, jestli se týkají použitého úseku.
- Jen PID, tedy Praha a Střední Čechy. Doba autem je bez dopravní situace.

## Zdroje dat

PID (CC BY 4.0), Golemio, pid.cz, OpenStreetMap (ODbL), trasy OSRM, adresy Photon,
ikony Lucide (ISC), písmo Schibsted Grotesk (OFL).
