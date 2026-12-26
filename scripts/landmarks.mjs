/**
 * Validace a slučování ručně sbíraných landmarků na peronu (sloupy/koše u metra)
 * do src/data/exits/pid-metro-landmarks.json (schema platform-landmarks/v1).
 *
 * Workflow terénního sběru (viz docs/DATA-SBER-PERON.md):
 *   1) V appce v detailu metro úseku klikni „šablona sběru" → zkopíruje záznam.
 *   2) Na peronu doplň, kde přesně stát (pole „landmarkRef" a „note"), tj. nahraď
 *      texty začínající „DOPLŇ:".
 *   3) Každý takový záznam vlož do souboru `docs/landmarks-inbox.json` jako prvek
 *      JSON pole, např.  [ {záznam1}, {záznam2} ].
 *   4) Spusť:  npm run landmarks:add
 *      → zvaliduje (chytne nedoplněné „DOPLŇ:", špatné vozy, chybějící pole),
 *        odstraní duplicity (podle id) a sloučí do pid-metro-landmarks.json.
 *   5) Zkontroluj git diff, `npm test`, commit, `npm run deploy`.
 *
 * Kontrola bez přidávání:  npm run landmarks:validate
 *
 * Použití:
 *   node scripts/landmarks.mjs validate
 *   node scripts/landmarks.mjs add [cesta/k/inbox.json]   (default docs/landmarks-inbox.json)
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA = resolve(__dirname, '../src/data/exits/pid-metro-landmarks.json');
const SCHEMA = 'optiroute.platform-landmarks/v1';
const CONFIDENCE = ['verified', 'single', 'guess'];

/** Validuje jeden záznam; vrací pole chyb (prázdné = OK). */
export function validateRecord(r, idx) {
  const errs = [];
  const at = (msg) => errs.push(`záznam #${idx}${r?.id ? ` (${r.id})` : ''}: ${msg}`);
  if (!r || typeof r !== 'object' || Array.isArray(r)) return [`záznam #${idx}: není objekt`];

  const str = (k) => typeof r[k] === 'string' && r[k].trim().length > 0;
  if (!str('id')) at('chybí/ prázdné `id`');
  if (!str('line')) at('chybí `line` (např. "A"/"B"/"C")');
  if (!str('station')) at('chybí `station` (jméno stanice)');

  // stationId: string (GTFS stop_id metra) NEBO [lat, lng] (nouzovka)
  if (typeof r.stationId === 'string') {
    if (r.stationId.trim().length === 0) at('prázdné `stationId`');
  } else if (Array.isArray(r.stationId)) {
    if (r.stationId.length !== 2 || !r.stationId.every((n) => Number.isFinite(n))) {
      at('`stationId` jako souřadnice musí být [lat, lng] dvě čísla');
    }
  } else {
    at('chybí `stationId` (GTFS stop_id koleje, nebo [lat,lng])');
  }

  if (r.targetType !== 'exit' && r.targetType !== 'transfer') at('`targetType` musí být "exit" nebo "transfer"');
  if (!Number.isInteger(r.carNumber) || r.carNumber < 1) at('`carNumber` musí být celé číslo ≥ 1');

  if (!str('landmarkRef')) at('chybí `landmarkRef` (kde přesně stát)');
  // Nedoplněná šablona: texty „DOPLŇ:" musí uživatel nahradit.
  for (const k of ['landmarkRef', 'note', 'directionHeadsign']) {
    if (typeof r[k] === 'string' && r[k].includes('DOPLŇ')) at(`\`${k}\` je pořád nevyplněná šablona ("DOPLŇ…")`);
  }
  if (r.confidence !== undefined && !CONFIDENCE.includes(r.confidence)) {
    at(`\`confidence\` musí být jedno z: ${CONFIDENCE.join(', ')}`);
  }
  return errs;
}

function loadData() {
  const raw = JSON.parse(readFileSync(DATA, 'utf8'));
  if (raw.schema !== SCHEMA) throw new Error(`Neočekávané schema v ${DATA}: ${raw.schema}`);
  if (!Array.isArray(raw.records)) throw new Error('`records` není pole');
  return raw;
}

function validate() {
  const data = loadData();
  const errs = data.records.flatMap((r, i) => validateRecord(r, i));
  if (errs.length) {
    console.error(`❌ ${errs.length} chyb v pid-metro-landmarks.json:\n` + errs.map((e) => '  - ' + e).join('\n'));
    process.exit(1);
  }
  console.log(`✅ pid-metro-landmarks.json je v pořádku (${data.records.length} záznamů).`);
}

function add(inboxPath) {
  const inbox = resolve(process.cwd(), inboxPath || 'docs/landmarks-inbox.json');
  if (!existsSync(inbox)) {
    console.error(`❌ Vstupní soubor neexistuje: ${inbox}\n   Vytvoř JSON pole se záznamy ze „šablony sběru" a spusť znovu.`);
    process.exit(1);
  }
  let incoming = JSON.parse(readFileSync(inbox, 'utf8'));
  if (!Array.isArray(incoming)) incoming = [incoming]; // povolíme i jediný záznam
  if (incoming.length === 0) {
    console.log('Vstup je prázdný, není co přidat.');
    return;
  }
  const errs = incoming.flatMap((r, i) => validateRecord(r, i));
  if (errs.length) {
    console.error(`❌ Vstup NEBYL přidán - ${errs.length} chyb:\n` + errs.map((e) => '  - ' + e).join('\n'));
    process.exit(1);
  }
  const data = loadData();
  const byId = new Map(data.records.map((r) => [r.id, r]));
  let added = 0;
  let updated = 0;
  for (const r of incoming) {
    if (byId.has(r.id)) updated += 1;
    else added += 1;
    byId.set(r.id, r);
  }
  data.records = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  writeFileSync(DATA, JSON.stringify(data, null, 2) + '\n', 'utf8');
  console.log(`✅ Sloučeno: ${added} nových, ${updated} přepsaných. Celkem ${data.records.length} záznamů.`);
  console.log('   Zkontroluj `git diff`, spusť `npm test`, pak commit + `npm run deploy`.');
}

// CLI běží jen při přímém spuštění (ne při importu z testu).
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const cmd = process.argv[2];
  if (cmd === 'validate') validate();
  else if (cmd === 'add') add(process.argv[3]);
  else {
    console.error('Použití: node scripts/landmarks.mjs <validate | add [inbox.json]>');
    process.exit(1);
  }
}
