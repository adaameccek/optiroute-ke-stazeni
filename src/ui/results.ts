/**
 * Seznam alternativních tras po řádcích + nemožné varianty s důvody.
 */
import { dayOffsetSuffix, formatDuration, formatTime } from '../core/time';
import type { Itinerary, InfeasibleResult } from '../core/types';
import { el, clear, fmtCzk, fmtKm } from './dom';
import { iconOrEmoji } from './icons';

export function renderResults(
  container: HTMLElement,
  itineraries: Itinerary[],
  infeasible: InfeasibleResult[],
  selectedId: string | null,
  onSelect: (id: string) => void,
): void {
  clear(container);

  if (itineraries.length === 0 && infeasible.length === 0) return;

  if (itineraries.length > 0) {
    const list = el('div', { className: 'results-list', role: 'list', 'aria-label': 'Nalezené trasy' });
    for (const it of itineraries) {
      list.append(el('div', { role: 'listitem' }, renderRow(it, it.id === selectedId, onSelect)));
    }
    container.append(list);
  }

  if (infeasible.length > 0) {
    const box = el('div', { className: 'infeasible-list' });
    for (const inf of infeasible) {
      box.append(
        el(
          'div',
          { className: 'infeasible-row' },
          el('span', { 'aria-hidden': 'true' }, iconOrEmoji(inf.icon, { size: 14 })),
          el('span', {}, el('strong', {}, inf.name + ': '), inf.reason),
        ),
      );
    }
    container.append(box);
  }
}

/**
 * Řádek nese jen to, podle čeho se člověk rozhoduje: čas, cenu, jednu druhou
 * skutečnost a nejvýš jeden štítek. Emise, komfort, spolehlivost, délka
 * a časy odjezdu a příjezdu se přesunuly do detailu trasy - na šířce telefonu
 * se stejně nedaly porovnat a dělaly z každého řádku odstavec.
 *
 * Co ZŮSTÁVÁ i po zeštíhlení: tolerance času a upozornění na odhad. Bez nich
 * by appka působila jistěji, než na co má data.
 */
function renderRow(it: Itinerary, selected: boolean, onSelect: (id: string) => void): HTMLElement {
  // Jedna druhá skutečnost, seřazená podle toho, co člověka reálně zajímá.
  const druhaVec =
    it.transfers > 0
      ? `${it.transfers}× přestup`
      : it.waitMin > 0.4
        ? `čekání ${formatDuration(it.waitMin)}`
        : fmtKm(it.distanceKm);

  const meta = el(
    'div',
    { className: 'result-row__meta' },
    el('span', {}, fmtCzk(it.cost)),
    el('span', { className: 'result-row__dot', 'aria-hidden': 'true' }, '·'),
    el('span', {}, druhaVec),
  );

  // Nejvýš jeden štítek: nejdřív varování, pak doporučení, pak první ostatní.
  const stitek = it.windowNote
    ? { text: 'mimo okno', cls: ' badge--est', title: it.windowNote }
    : it.badges.includes('Doporučujeme')
      ? { text: 'Doporučujeme', cls: ' badge--rec', title: it.recommendReason }
      : it.badges.length
        ? { text: it.badges[0], cls: '', title: undefined }
        : null;

  const nazev = el('span', { className: 'result-row__name' }, it.name);
  if (stitek) {
    nazev.append(
      el(
        'span',
        { className: `badge${stitek.cls}`, ...(stitek.title ? { title: stitek.title } : {}) },
        stitek.text,
      ),
    );
  }

  // Poctivost: hlásíme jen tehdy, když je co hlásit. Chybějící slovo „odhad"
  // u reálných dat není lež, kdežto štítek na každém řádku byl jen šum.
  const jeOdhad = it.dataSource !== 'real';
  const pozn = el(
    'div',
    { className: 'result-row__unc' },
    `± ${Math.round(it.uncertaintyMin)} min`,
    jeOdhad
      ? el(
          'span',
          {
            className: 'result-row__est',
            title:
              it.dataSource === 'estimate'
                ? 'Trasa i čas jsou odhad z modelu, ne z reálných dat.'
                : 'Geometrie trasy je reálná, čas je modelový odhad.',
          },
          ' · odhad',
        )
      : null,
  );

  return el(
    'button',
    {
      className: 'result-row',
      type: 'button',
      'aria-pressed': String(selected),
      style: `--row-color:${it.color}`,
      onclick: () => onSelect(it.id),
      title: `${formatTime(it.departureMs)} → ${formatTime(it.arrivalMs)}${dayOffsetSuffix(it.departureMs, it.arrivalMs)}`,
    },
    el('span', { className: 'result-row__icon', 'aria-hidden': 'true' }, iconOrEmoji(it.icon, { size: 20 })),
    el('span', { className: 'result-row__main' }, nazev, meta),
    el('span', { className: 'result-row__right' }, el('span', { className: 'result-row__time' }, formatDuration(it.totalMin)), pozn),
  );
}
