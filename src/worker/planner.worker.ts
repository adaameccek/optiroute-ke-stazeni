/** Výpočet spojení mimo hlavní vlákno, ať se obrazovka nezasekává. */
import waterRaw from '../data/water.json';
import { Engine, type FetchJson } from './engine';
import type { WorkerCall, WorkerReply } from './protocol';

const fetchJson: FetchJson = async <T>(url: string, fresh: boolean): Promise<T> => {
  const res = await fetch(url, fresh ? { cache: 'no-cache' } : undefined);
  if (!res.ok) throw new Error(`Jízdní řád se nestáhl (${res.status}).`);
  return (await res.json()) as T;
};

const engine = new Engine(fetchJson, waterRaw as unknown as ConstructorParameters<typeof Engine>[1]);

/** Dotazy se vyřizují po jednom: plán nesmí začít dřív, než je řád načtený. */
let queue: Promise<void> = Promise.resolve();

self.onmessage = (event: MessageEvent<WorkerCall>) => {
  const { id, type, req } = event.data;
  queue = queue.then(async () => {
    let reply: WorkerReply;
    try {
      reply = { id, ok: true, res: await engine.handle(type, req) };
    } catch (e) {
      reply = { id, ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    self.postMessage(reply);
  });
};
