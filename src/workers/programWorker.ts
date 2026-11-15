/**
 * Sandbox pro uživatelské programy (řazení/filtr/hledání).
 * Běží ve workeru: nekonečná smyčka v programu nezamrazí aplikaci -
 * hlavní vlákno worker po timeoutu ukončí (viz programRun.ts).
 */
/// <reference lib="webworker" />
import { dispatchProgram, type LiteItinerary, type RunCtx, type RunKind } from '../core/programDispatch';

interface Req {
  jsSource: string;
  kind: RunKind;
  itins: LiteItinerary[];
  ctx: RunCtx;
}

self.onmessage = (e: MessageEvent<Req>) => {
  const { jsSource, kind, itins, ctx } = e.data;
  try {
    const fn = new Function(`return (${jsSource});`)() as (...args: unknown[]) => unknown;
    self.postMessage({ ok: true, ids: dispatchProgram(fn, kind, itins, ctx) });
  } catch (err) {
    self.postMessage({ ok: false, error: err instanceof Error ? err.message : 'Program selhal.' });
  }
};
