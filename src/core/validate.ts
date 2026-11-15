/**
 * Sdílená sanitizace hodnot z NEDŮVĚRYHODNÝCH zdrojů (sdílený odkaz, import JSON,
 * localStorage po ruční editaci). Centralizované, ať se stejná třída dat čistí
 * všude stejně - dřív se jméno bodu escapovalo jen na mapě, barva nevalidovala
 * vůbec (viz audit 2026-07-18, nemoc „nesymetrická validace").
 */

/** Výchozí barva entity (profil/režim/profil hledání), když uživatel žádnou nezadal. */
export const DEFAULT_ENTITY_COLOR = '#3b82f6';

// #RGB / #RGBA / #RRGGBB / #RRGGBBAA nebo rgb()/rgba()/hsl()/hsla() bez ; a bez url().
const COLOR_RE = /^#[0-9a-fA-F]{3,8}$|^(?:rgb|hsl)a?\([0-9.,%\s/]+\)$/;

/** True jen pro skutečnou CSS barvu - blokuje injekci typu `#000;background:url(https://evil)`. */
export function isColor(v: unknown): v is string {
  return typeof v === 'string' && COLOR_RE.test(v.trim());
}

/** Barva z untrusted zdroje, nebo default (nikdy nepustí libovolný řetězec do inline style). */
export function safeColor(v: unknown, fallback: string = DEFAULT_ENTITY_COLOR): string {
  return isColor(v) ? (v as string).trim() : fallback;
}

/** Ořez textu z untrusted zdroje na rozumnou délku + koerce na string. */
export function clipText(v: unknown, max = 80): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}
