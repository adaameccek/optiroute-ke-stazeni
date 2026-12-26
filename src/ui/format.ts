/** Časy a vzdálenosti tak, jak je čte člověk. Vstupy jsou v epoch sekundách. */
import { formatDuration, formatTime, pragueDayDiff, pragueParts } from '../core/time';

export const clock = (sec: number): string => formatTime(sec * 1000);

export const duration = (sec: number): string => formatDuration(sec / 60);

export const distance = (meters: number): string =>
  meters < 1000 ? `${Math.round(meters / 10) * 10} m` : `${(meters / 1000).toFixed(1).replace('.', ',')} km`;

const WEEKDAYS = ['ne', 'po', 'út', 'st', 'čt', 'pá', 'so'];

/** '' pro dnešek, jinak „zítra“, „včera“ nebo „po 29. 12.“. */
export function dayLabel(sec: number, now: number): string {
  const diff = pragueDayDiff(now * 1000, sec * 1000);
  if (diff === 0) return '';
  if (diff === 1) return 'zítra';
  if (diff === -1) return 'včera';
  const p = pragueParts(sec * 1000);
  const weekday = WEEKDAYS[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()];
  return `${weekday} ${p.day}. ${p.month}.`;
}

/** „za 4 min“ pro odjezdy v nejbližší hodině, jinak ''. */
export function countdown(depart: number, now: number): string {
  const min = Math.floor((depart - now) / 60);
  if (min < 0 || min > 60) return '';
  return min === 0 ? 'vyraž hned' : `za ${min} min`;
}

/** 'YYYY-MM-DDTHH:MM' pražského času pro <input type="datetime-local">. */
export function toLocalInput(sec: number): string {
  const p = pragueParts(sec * 1000);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${p.year}-${two(p.month)}-${two(p.day)}T${two(p.hour)}:${two(p.minute)}`;
}

export function plural(n: number, one: string, few: string, many: string): string {
  return `${n} ${n === 1 ? one : n >= 2 && n <= 4 ? few : many}`;
}
