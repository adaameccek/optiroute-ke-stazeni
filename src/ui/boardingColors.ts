/**
 * Sémantické barvy featury #2 (nástup/výstup/přestup) - JEDNA sada pro mapu
 * i schéma nástupiště. Dřív si protiřečily: schéma mělo výstup ZELENÝ, mapa
 * zelenou jako NÁSTUP a výstup červený (audit #36 - zelená znamenala opak).
 * Sjednoceno: nástup = zelená, výstup = červená, přestup = fialová.
 */
export const BOARDING_COLOR = {
  board: '#2f7d32', // nástup / doporučený vůz
  exit: '#c2333f', // výstup ze stanice
  transfer: '#7a4fb0', // přestup na jinou linku
} as const;
