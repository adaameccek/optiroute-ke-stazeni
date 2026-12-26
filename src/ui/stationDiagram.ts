/**
 * Schéma nástupiště metra (featura #2B) - jednoduché SVG z OpenStreetMap dat
 * (src/data/exits/pid-metro-osm.json): nástupiště jako pruh s vozy soupravy,
 * doporučený vůz zvýrazněný, a promítnuté výstupy / eskalátory / výtahy / koše.
 *
 * Sloupy v OSM nejsou (ověřeno) - proto ve schématu nejsou; doplní je až
 * případný ruční sběr (viz docs/DATA-SBER-PERON.md).
 */
import { esc } from './dom';
import { BOARDING_COLOR } from './boardingColors';

/** Schéma nástupiště z OpenStreetMap (pozice vozů, výstupů, eskalátorů, výtahů, košů). */
export interface StationSchemaTrack {
  platformId: string;
  platformCode: string;
  lengthM: number;
  cars: Array<{ car: number; t: number }>;
  marks: Array<{ kind: string; label: string; t: number }>;
}

const MARK = {
  // Výstup červený (jako na mapě) - dřív zelený, což protiřečilo mapě, kde je
  // zelená nástup. Doporučený vůz („▼ váš vůz") zůstává zelený = nástup.
  exit: { color: BOARDING_COLOR.exit, glyph: '▲', label: 'výstup' },
  escalator: { color: '#1769aa', glyph: '▟', label: 'eskalátor' },
  elevator: { color: '#7a4fb0', glyph: '⬍', label: 'výtah' },
  basket: { color: '#a06a1e', glyph: '●', label: 'koš' },
} as const;

/**
 * Vrátí SVG markup schématu koleje. `recommendedCar` (1…carOf) se zvýrazní,
 * `exitLabel` označí cílový výstup.
 */
export function stationDiagramSvg(
  track: StationSchemaTrack,
  carOf: number,
  recommendedCar: number,
  exitLabel: string,
): string {
  const W = 340;
  const H = 128;
  const pad = 16;
  const barY = 58;
  const barH = 22;

  // Osa dat má t=0/1 ve STŘEDECH krajních vozů (boarding areas), ne na hranách
  // nástupiště - boxy vozů proto roztáhneme o půl rozteče na každou stranu,
  // aby střed boxu vozu i ležel přesně na t=(i−1)/(carOf−1) jako značky.
  const half = carOf > 1 ? 0.5 / (carOf - 1) : 0.5;
  const ts = [-half, 1 + half, ...track.marks.map((m) => m.t), ...track.cars.map((c) => c.t)];
  const tMin = Math.min(...ts);
  const tMax = Math.max(...ts);
  const span = tMax - tMin || 1;
  const x = (t: number): number => pad + ((t - tMin) / span) * (W - 2 * pad);
  const x0 = x(-half);
  const x1 = x(1 + half);
  const cw = (x1 - x0) / carOf;

  const parts: string[] = [];

  // Nástupiště (pruh) + vozy soupravy.
  parts.push(`<rect x="${x0.toFixed(1)}" y="${barY}" width="${(x1 - x0).toFixed(1)}" height="${barH}" rx="4" fill="currentColor" opacity="0.08" stroke="currentColor" stroke-opacity="0.25"/>`);
  for (let i = 1; i <= carOf; i++) {
    const cx = x0 + (i - 1) * cw;
    const isRec = i === recommendedCar;
    if (isRec) {
      parts.push(`<rect x="${cx.toFixed(1)}" y="${barY}" width="${cw.toFixed(1)}" height="${barH}" rx="3" fill="${BOARDING_COLOR.board}" opacity="0.85"/>`);
    }
    if (i > 1) parts.push(`<line x1="${cx.toFixed(1)}" y1="${barY}" x2="${cx.toFixed(1)}" y2="${barY + barH}" stroke="currentColor" stroke-opacity="0.25"/>`);
    parts.push(`<text x="${(cx + cw / 2).toFixed(1)}" y="${barY + barH / 2 + 4}" text-anchor="middle" font-size="11" fill="${isRec ? '#fff' : 'currentColor'}" font-weight="${isRec ? '700' : '400'}">${i}</text>`);
  }
  // Popisek doporučeného vozu.
  const recX = x0 + (recommendedCar - 0.5) * cw;
  parts.push(`<text x="${recX.toFixed(1)}" y="${barY - 22}" text-anchor="middle" font-size="10" fill="${BOARDING_COLOR.board}" font-weight="700">▼ váš vůz</text>`);
  parts.push(`<line x1="${recX.toFixed(1)}" y1="${barY - 18}" x2="${recX.toFixed(1)}" y2="${barY - 4}" stroke="${BOARDING_COLOR.board}" stroke-width="1.5"/>`);

  // Značky nad pruhem (výstupy, eskalátory, výtahy) a pod pruhem (koše).
  const usedKinds = new Set<string>();
  for (const m of track.marks) {
    const spec = MARK[m.kind as keyof typeof MARK];
    if (!spec) continue;
    usedKinds.add(m.kind);
    const mx = x(m.t);
    if (m.kind === 'basket') {
      parts.push(`<text x="${mx.toFixed(1)}" y="${barY + barH + 14}" text-anchor="middle" font-size="10" fill="${spec.color}">${spec.glyph}</text>`);
    } else {
      const isExit = m.kind === 'exit';
      parts.push(`<text x="${mx.toFixed(1)}" y="${barY - 4}" text-anchor="middle" font-size="11" fill="${spec.color}">${spec.glyph}</text>`);
      if (isExit) parts.push(`<text x="${mx.toFixed(1)}" y="${barY - 30}" text-anchor="middle" font-size="9" fill="${spec.color}" font-weight="600">${esc(m.label)}</text>`);
    }
  }

  // Legenda.
  let lx = pad;
  const legY = H - 6;
  const legend: string[] = [];
  for (const k of ['exit', 'escalator', 'elevator', 'basket'] as const) {
    if (!usedKinds.has(k)) continue;
    const spec = MARK[k];
    legend.push(`<text x="${lx}" y="${legY}" font-size="9" fill="${spec.color}">${spec.glyph}</text><text x="${lx + 11}" y="${legY}" font-size="9" fill="currentColor" opacity="0.7">${spec.label}</text>`);
    lx += 18 + spec.label.length * 5.2;
  }

  return (
    `<svg viewBox="0 0 ${W} ${H}" width="100%" style="max-width:${W}px;font-family:inherit" role="img" ` +
    `aria-label="Schéma nástupiště - doporučený ${recommendedCar}. vůz z ${carOf}, výstup ${esc(exitLabel)}">` +
    `<text x="${pad}" y="16" font-size="10" fill="currentColor" opacity="0.7">Nástupiště (${track.lengthM} m) · vůz nejblíž „${esc(exitLabel)}"</text>` +
    parts.join('') +
    legend.join('') +
    `</svg>`
  );
}
