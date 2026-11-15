/**
 * Web worker pro parsování GTFS - dekomprese a CSV parsování desítek MB
 * nesmí blokovat hlavní vlákno (UI by se sekalo). Umí dvě úlohy:
 *  - zip feed (bytes) s volitelným ořezem na bbox,
 *  - celostátní dataset ČR (stahuje a streamuje přímo ve workeru).
 * Průběh hlásí zprávami { progress }.
 */
/// <reference lib="webworker" />
import { parseGtfsZip } from '../data/gtfs';
import { parseGtfsZipFiltered, type GtfsBbox } from '../data/gtfsLarge';
import { importCzMerged } from '../data/gtfsCz';

export type GtfsWorkerRequest =
  | { task: 'zip'; bytes: Uint8Array; bbox: GtfsBbox | null; serviceDate: string; maxLines?: number }
  | { task: 'cz'; bbox: GtfsBbox; serviceDate: string; maxLines?: number };

self.onmessage = async (e: MessageEvent<GtfsWorkerRequest>) => {
  const req = e.data;
  try {
    if (req.task === 'cz') {
      const result = await importCzMerged({
        bbox: req.bbox,
        serviceDate: req.serviceDate,
        maxLines: req.maxLines,
        onProgress: (text) => self.postMessage({ progress: text }),
      });
      self.postMessage({ ok: true, result });
      return;
    }
    const onProgress = (text: string): void => self.postMessage({ progress: text });
    const result = req.bbox
      ? await parseGtfsZipFiltered(req.bytes, { bbox: req.bbox, serviceDate: req.serviceDate, maxLines: req.maxLines, onProgress })
      : parseGtfsZip(req.bytes, { serviceDate: req.serviceDate, maxLines: req.maxLines, onProgress });
    self.postMessage({ ok: true, result });
  } catch (err) {
    self.postMessage({ ok: false, error: err instanceof Error ? err.message : 'GTFS se nepodařilo zpracovat.' });
  }
};
