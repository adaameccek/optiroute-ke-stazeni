// @vitest-environment jsdom
/**
 * Poslední článek řetězu hlášení průběhu: co doopravdy uvidí člověk v dialogu
 * „Jízdní řády MHD". Parser hlásí fáze (tests/gtfs*.test.ts), tady se ověřuje,
 * že se hláška vykreslí, že u ní tikají vteřiny (na telefonu je to jediný
 * důkaz, že appka žije) a hlavně že tikání NEPŘEPÍŠE výsledek ani chybu.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  importGtfsBytes: vi.fn(),
  fetchCatalogFeed: vi.fn(),
}));

vi.mock('../src/data/gtfsImport', () => ({
  importGtfsBytes: h.importGtfsBytes,
  importGtfsCz: vi.fn(),
}));

vi.mock('../src/data/feeds', async (orig) => {
  const real = await orig<typeof import('../src/data/feeds')>();
  return { ...real, fetchCatalogFeed: h.fetchCatalogFeed };
});

import { openTransitEditor } from '../src/ui/transitEditor';
import { Store, defaultState } from '../src/state/store';

/** Dialog + store s vyplněnými body A a B (velký feed jinak import odmítne). */
function otevriDialog(): void {
  const store = new Store({
    ...defaultState(),
    origin: { lat: 50.0709, lng: 14.4033 },
    destination: { lat: 50.1088, lng: 14.5793 },
  });
  openTransitEditor(store, { onChanged: () => {}, requestStopPick: () => {} });
}

/** Tlačítko pro stažení PID z katalogu. */
function tlacitkoPid(): HTMLButtonElement {
  const b = [...document.querySelectorAll('button')].find((x) => /Stáhnout.*PID/.test(x.textContent ?? ''));
  if (!b) throw new Error('tlačítko pro stažení PID v dialogu není');
  return b as HTMLButtonElement;
}

const stav = (): string => document.querySelector('[role="status"]')?.textContent ?? '';
const alert = (): string => document.querySelector('[role="alert"]')?.textContent ?? '';

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '';
  h.importGtfsBytes.mockReset();
  h.fetchCatalogFeed.mockReset();
  h.fetchCatalogFeed.mockResolvedValue({
    notModified: false,
    bytes: new Uint8Array([1, 2, 3]),
    validators: { etag: null, lastModified: null },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('import jízdních řádů - co uvidí člověk během čekání', () => {
  it('vykreslí hlášku z parseru a přičítá k ní odtikané vteřiny', async () => {
    let hotovo!: (v: unknown) => void;
    h.importGtfsBytes.mockImplementation((_b: unknown, _o: unknown, onProgress?: (t: string) => void) => {
      onProgress?.('Procházím jízdní časy… 200 tis. řádků');
      return new Promise((res) => {
        hotovo = res;
      });
    });

    otevriDialog();
    tlacitkoPid().click();
    await vi.advanceTimersByTimeAsync(0);

    expect(stav()).toContain('Procházím jízdní časy… 200 tis. řádků');

    // Bez tikajících vteřin je dlouhé zpracování k nerozeznání od zamrznutí.
    await vi.advanceTimersByTimeAsync(3000);
    expect(stav()).toContain('· 3 s');
    await vi.advanceTimersByTimeAsync(4000);
    expect(stav()).toContain('· 7 s');

    hotovo({ network: { stops: [], lines: [] }, stats: { stops: 0, lines: 0, trips: 0 }, warnings: [] });
    await vi.advanceTimersByTimeAsync(0);
  });

  it('chybová hláška zůstane - tikání ji nesmí přepsat', async () => {
    h.importGtfsBytes.mockImplementation((_b: unknown, _o: unknown, onProgress?: (t: string) => void) => {
      onProgress?.('Procházím jízdní časy…');
      return Promise.reject(new Error('Zpracování jízdních řádů se zastavilo - prohlížeči nejspíš došla paměť.'));
    });

    otevriDialog();
    tlacitkoPid().click();
    await vi.advanceTimersByTimeAsync(0);

    expect(alert()).toContain('došla paměť');

    // Kdyby časovač běžel dál, po vteřině by hlášku smazal a uživatel by
    // zůstal u textu „Procházím jízdní časy… · 12 s", který nikam nevede.
    await vi.advanceTimersByTimeAsync(5000);
    expect(alert()).toContain('došla paměť');
    expect(stav()).not.toContain('Procházím jízdní časy');
  });

  it('po dokončení importu zůstane vidět výsledek, ne průběh', async () => {
    h.importGtfsBytes.mockImplementation((_b: unknown, _o: unknown, onProgress?: (t: string) => void) => {
      onProgress?.('Sestavuji linky a trasy…');
      return Promise.resolve({
        network: { stops: [{ id: 'S1', name: 'A', lat: 50, lng: 14 }], lines: [], maxAccessKm: 1.2, transferMin: 3, source: 'gtfs' },
        stats: { stops: 1, lines: 0, trips: 0 },
        warnings: [],
      });
    });

    otevriDialog();
    tlacitkoPid().click();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5000);

    expect(document.body.textContent).toContain('Importováno');
    expect(stav()).not.toContain('Sestavuji linky');
    // Časovač po sobě uklidí - jinak by tikal každou vteřinu do konce session.
    expect(vi.getTimerCount()).toBe(0);
  });
});
