/**
 * Práce s časem v pásmu Europe/Prague.
 * Jízdní řády jsou v lokálním nástěnném čase, proto převody jdou přes Intl
 * (správně řeší letní a zimní čas).
 */

export const TZ = 'Europe/Prague';

const partsFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export interface LocalParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** Rozklad absolutního času na lokální složky v Europe/Prague. */
export function pragueParts(ms: number): LocalParts {
  const parts = partsFmt.formatToParts(new Date(ms));
  const get = (type: string): number =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  // Intl může vrátit hour 24 o půlnoci - normalizujeme na 0.
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') % 24,
    minute: get('minute'),
    second: get('second'),
  };
}

/**
 * Absolutní čas (ms) odpovídající lokálnímu pražskému času.
 * Při jarní změně času (neexistující hodina) vrací nejbližší platný čas po ní;
 * při podzimní (dvojitá hodina, kdy lokální čas nastane dvakrát) vrací PRVNÍ
 * (dřívější) výskyt - to je pro cestujícího konzervativní volba.
 */
export function msFromPragueLocal(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): number {
  // První odhad: jako by lokální čas byl UTC.
  let guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  // Dvě iterace korekce podle skutečného offsetu - konverguje pro reálná pásma.
  for (let i = 0; i < 2; i++) {
    const p = pragueParts(guess);
    const haveUtcLike = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const wantUtcLike = Date.UTC(year, month - 1, day, hour, minute, 0);
    guess += wantUtcLike - haveUtcLike;
  }
  // Podzimní dvojitá hodina: iterace skončí na pozdějším výskytu. Když i o hodinu
  // dříve sedí stejné požadované lokální složky, je to první výskyt - preferujeme ho.
  const earlier = guess - 3_600_000;
  const pe = pragueParts(earlier);
  if (
    pe.year === year &&
    pe.month === month &&
    pe.day === day &&
    pe.hour === hour % 24 &&
    pe.minute === minute
  ) {
    return earlier;
  }
  return guess;
}

const timeFmt = new Intl.DateTimeFormat('cs-CZ', {
  timeZone: TZ,
  hour: '2-digit',
  minute: '2-digit',
});

/** Lokální čas „14:05". */
export function formatTime(ms: number): string {
  return timeFmt.format(new Date(ms));
}

/** Trvání v minutách → lidský zápis „1 h 25 min" / „45 min" / „< 1 min". */
export function formatDuration(minutes: number): string {
  if (!Number.isFinite(minutes)) return '-';
  if (minutes < 1) return '< 1 min';
  const total = Math.round(minutes);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} h`;
  return `${h} h ${m} min`;
}

/**
 * O kolik lokálních (pražských) kalendářních dnů je `bMs` později než `aMs`.
 * 0 = týž den, 1 = následující den… Používá lokální datum, ne 24h okna,
 * takže 23:55 → 00:10 vrací 1.
 */
export function pragueDayDiff(aMs: number, bMs: number): number {
  const a = pragueParts(aMs);
  const b = pragueParts(bMs);
  const aDays = Date.UTC(a.year, a.month - 1, a.day) / 86_400_000;
  const bDays = Date.UTC(b.year, b.month - 1, b.day) / 86_400_000;
  return Math.round(bDays - aDays);
}
