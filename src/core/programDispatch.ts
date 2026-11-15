/**
 * Sdílené vyhodnocení zkompilovaného uživatelského programu na trasy → seznam id.
 * JEDNA kopie pro sandbox worker (produkce) i fallback bez Workeru (testy) - dřív
 * to byly dvě kopie, které se rozešly: u „hledání" worker na ne-pole HÁZEL chybu,
 * fallback tiše vracel []; worker filtroval id na string, fallback ne (audit #22).
 */
export type RunKind = 'filter' | 'sort' | 'search';

export type LiteItinerary = Record<string, unknown> & { id: string };
export type RunCtx = { hour: number; day: number; weekend: boolean };

export function dispatchProgram(
  fn: (...args: unknown[]) => unknown,
  kind: RunKind,
  itins: LiteItinerary[],
  ctx: RunCtx,
): string[] {
  if (kind === 'filter') {
    return itins.filter((t) => Boolean(fn(t, ctx))).map((t) => t.id);
  }
  if (kind === 'sort') {
    return [...itins].sort((a, b) => Number(fn(a, b, ctx)) || 0).map((t) => t.id);
  }
  // hledání: musí vrátit pole tras; id filtrujeme na string (chyba se propaguje výš).
  const res = fn(itins, ctx);
  if (!Array.isArray(res)) throw new Error('Program hledání musí vrátit pole tras.');
  return res.map((t) => (t as { id?: unknown }).id).filter((x): x is string => typeof x === 'string');
}
