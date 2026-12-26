/**
 * Mimořádnosti a výluky PID (přes `/api/provoz`) a jejich přiřazení ke spojením.
 * PID je vede po linkách, proto se hlásí „na lince“, ne na konkrétním úseku.
 */
import type { JourneyView } from '../core/view';

export interface Alert {
  id: string;
  kind: 'incident' | 'planned';
  title: string;
  url: string;
  /** Epoch s. */
  from: number;
  /** Epoch s, null = do odvolání. */
  to: number | null;
  lines: string[];
}

export interface JourneyAlert extends Alert {
  /** Linky spojení, kterých se to týká. */
  hit: string[];
  /** Čerstvá mimořádnost, na kterou se má upozornit hned v seznamu. */
  urgent: boolean;
}

/** Mimořádnost starší než tohle už není „teď se něco děje“, ale dlouhodobé omezení. */
const FRESH_SEC = 36 * 3600;

export function alertsFor(alerts: Alert[], journey: JourneyView): JourneyAlert[] {
  const used = new Set(journey.legs.flatMap((l) => (l.kind === 'ride' ? [l.line.toUpperCase()] : [])));
  if (!used.size) return [];
  const out: JourneyAlert[] = [];
  for (const alert of alerts) {
    if (alert.from > journey.arrive || (alert.to !== null && alert.to < journey.depart)) continue;
    const hit = alert.lines.filter((line) => used.has(line.toUpperCase()));
    if (!hit.length) continue;
    out.push({ ...alert, hit, urgent: alert.kind === 'incident' && journey.depart - alert.from <= FRESH_SEC });
  }
  return out.sort((a, b) => Number(b.urgent) - Number(a.urgent) || b.from - a.from);
}

/** Null, když se seznam nepodařilo stáhnout (appka pak mlčí, netvrdí „vše jede“). */
export async function fetchAlerts(): Promise<Alert[] | null> {
  try {
    const res = await fetch('/api/provoz', { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const data = (await res.json()) as { items?: Alert[] };
    return Array.isArray(data.items) ? data.items : null;
  } catch {
    return null;
  }
}
