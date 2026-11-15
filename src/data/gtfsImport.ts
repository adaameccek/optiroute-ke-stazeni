/**
 * Import GTFS přes web worker (hlavní vlákno se neseká) s fallbackem
 * na přímé zpracování tam, kde worker není (testy, stará prostředí).
 */
import type { GtfsImportResult } from './gtfs';
import { parseGtfsZip } from './gtfs';
import { parseGtfsZipFiltered, type GtfsBbox } from './gtfsLarge';
import { importCzMerged } from './gtfsCz';

export interface GtfsImportOptions {
  bbox: GtfsBbox | null;
  serviceDate: string;
  maxLines?: number;
}

type WorkerMsg = { progress?: string; ok?: boolean; result?: GtfsImportResult; error?: string };

/**
 * Ticho delší než tohle bereme jako konec workeru. Import hlásí průběh po
 * každých 200 tis. řádcích, takže tříminutové úplné ticho neznamená „pomalý
 * telefon", ale že ho prohlížeč zabil - typicky kvůli paměti. Bez tohohle
 * hlídače by promise nikdy nedoběhla, `importing` zůstalo `true` a tlačítko
 * importu by šlo odemknout jedině obnovením stránky.
 */
const STALL_MS = 180_000;

function runWorker(
  payload: unknown,
  transfer: Transferable[],
  onProgress?: (t: string) => void,
): Promise<GtfsImportResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/gtfsWorker.ts', import.meta.url), { type: 'module' });
    let stall: ReturnType<typeof setTimeout> | undefined;
    const done = (fn: () => void): void => {
      if (stall !== undefined) clearTimeout(stall);
      worker.terminate();
      fn();
    };
    /** Každá známka života posouvá hlídač. */
    const arm = (): void => {
      if (stall !== undefined) clearTimeout(stall);
      stall = setTimeout(() => {
        done(() =>
          reject(
            new Error(
              'Zpracování jízdních řádů se zastavilo - prohlížeči nejspíš došla paměť. ' +
                'Zkuste to znovu s bližšími body A a B (síť se ořezává na okolí trasy) a se zavřenými ostatními záložkami.',
            ),
          ),
        );
      }, STALL_MS);
    };
    worker.onmessage = (e: MessageEvent<WorkerMsg>) => {
      if (e.data.progress) {
        arm();
        onProgress?.(e.data.progress);
        return;
      }
      if (e.data.ok && e.data.result) done(() => resolve(e.data.result!));
      else done(() => reject(new Error(e.data.error ?? 'GTFS se nepodařilo zpracovat.')));
    };
    worker.onerror = () => done(() => reject(new Error('Zpracování GTFS na pozadí selhalo.')));
    arm();
    worker.postMessage(payload, transfer);
  });
}

export function importGtfsBytes(
  bytes: Uint8Array,
  opts: GtfsImportOptions,
  onProgress?: (t: string) => void,
): Promise<GtfsImportResult> {
  if (typeof Worker === 'undefined') {
    return opts.bbox
      ? parseGtfsZipFiltered(bytes, { bbox: opts.bbox, serviceDate: opts.serviceDate, maxLines: opts.maxLines, onProgress })
      : Promise.resolve(parseGtfsZip(bytes, { serviceDate: opts.serviceDate, maxLines: opts.maxLines, onProgress }));
  }
  // Buffer předáváme transferem - bez kopie desítek MB.
  return runWorker(
    { task: 'zip', bytes, bbox: opts.bbox, serviceDate: opts.serviceDate, maxLines: opts.maxLines },
    [bytes.buffer],
    onProgress,
  );
}

/** Celostátní dataset ČR - stahování i streamování běží ve workeru. */
export function importGtfsCz(
  bbox: GtfsBbox,
  serviceDate: string,
  onProgress?: (t: string) => void,
): Promise<GtfsImportResult> {
  if (typeof Worker === 'undefined') {
    return importCzMerged({ bbox, serviceDate, onProgress });
  }
  return runWorker({ task: 'cz', bbox, serviceDate }, [], onProgress);
}
