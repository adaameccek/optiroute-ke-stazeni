/**
 * Pole „Odkud“ / „Kam“: poloha, oblíbená a nedávná místa, zastávky z jízdního
 * řádu (hned, bez sítě) a adresy z Photonu.
 */
import { searchStops, type StopPlace } from '../core/stopsearch';
import type { Vehicle } from '../core/timetable';
import type { PlaceRef } from '../core/view';
import { distinctHits, parseCoordinates, searchAddress, type GeocodeHit } from '../data/geocode';
import { samePlace, type Prefs } from '../state/prefs';
import { clear, debounce, el } from './dom';
import { icon, type IconName } from './icons';

export interface PlaceInputOptions {
  id: string;
  label: string;
  placeholder: string;
  places: () => StopPlace[];
  prefs: () => Prefs;
  onPick: (place: PlaceRef) => void;
  onLocate: () => void;
  onTogglePin: (place: PlaceRef) => void;
}

export interface PlaceInput {
  element: HTMLElement;
  set(place: PlaceRef | null): void;
  focus(): void;
}

interface Item {
  icon: IconName;
  title: string;
  sub?: string;
  vehicles?: Vehicle[];
  place?: PlaceRef;
  locate?: boolean;
  pinned?: boolean;
}

export function createPlaceInput(o: PlaceInputOptions): PlaceInput {
  const listId = `${o.id}-list`;
  const input = el('input', {
    id: o.id,
    type: 'text',
    placeholder: o.placeholder,
    autocomplete: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    enterkeyhint: 'search',
    role: 'combobox',
    'aria-autocomplete': 'list',
    'aria-expanded': 'false',
    'aria-controls': listId,
  });
  const list = el('ul', { id: listId, className: 'suggest', role: 'listbox', hidden: true });
  const element = el('div', { className: 'place' }, el('label', { for: o.id }, o.label), input, list);

  let current: PlaceRef | null = null;
  let items: Item[] = [];
  let active = 0;
  let addresses: GeocodeHit[] = [];
  let addressNote = '';
  let request: AbortController | null = null;

  const close = (): void => {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };

  const choose = (item: Item): void => {
    close();
    input.blur();
    if (item.locate) o.onLocate();
    else if (item.place) {
      current = item.place;
      input.value = item.place.name;
      o.onPick(item.place);
    }
  };

  const build = (): void => {
    const prefs = o.prefs();
    const text = input.value.trim();
    const browsing = !text || text === current?.name;
    items = [];
    const stored = (place: PlaceRef, pinned: boolean): Item => ({
      icon: pinned ? 'star' : 'clock',
      title: place.name,
      place,
      pinned,
    });
    if (browsing) {
      items.push({ icon: 'locate', title: 'Moje poloha', locate: true });
      items.push(...prefs.pinned.map((p) => stored(p, true)));
      items.push(...prefs.recents.map((p) => stored(p, false)));
    } else {
      const coords = parseCoordinates(text);
      if (coords) {
        const name = `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`;
        items.push({ icon: 'pin', title: name, sub: 'souřadnice', place: { ...coords, name } });
      }
      const query = text.toLowerCase();
      items.push(...prefs.pinned.filter((p) => p.name.toLowerCase().includes(query)).map((p) => stored(p, true)));
      for (const stop of searchStops(o.places(), text, 6)) {
        const place = { name: stop.name, lat: stop.lat, lng: stop.lng, node: stop.node || undefined };
        items.push({
          icon: stop.vehicles[0] ?? 'bus',
          title: stop.name,
          sub: stop.zone && !/^(P|0|B|-)$/.test(stop.zone) ? `zastávka, pásmo ${stop.zone}` : 'zastávka',
          vehicles: stop.vehicles,
          place,
          pinned: prefs.pinned.some((p) => samePlace(p, place)),
        });
      }
      const listed = items.flatMap((i) => (i.place ? [i.place] : []));
      for (const hit of distinctHits(addresses, listed).slice(0, 6)) {
        const place = { name: hit.name, lat: hit.lat, lng: hit.lng };
        items.push({ icon: 'pin', title: hit.name, sub: hit.detail, place });
      }
    }
    active = Math.min(active, Math.max(0, items.length - 1));
  };

  const render = (): void => {
    build();
    clear(list);
    items.forEach((item, i) => {
      const row = el(
        'li',
        {
          id: `${listId}-${i}`,
          role: 'option',
          className: i === active ? 'active' : '',
          'aria-selected': String(i === active),
          onclick: () => choose(item),
        },
        el('span', { className: 'suggest-icon' }, icon(item.icon, 17)),
        el(
          'span',
          { className: 'suggest-text' },
          el('strong', {}, item.title),
          item.sub ? el('small', {}, item.sub) : null,
        ),
        item.vehicles && item.vehicles.length > 1
          ? el('span', { className: 'suggest-modes' }, ...item.vehicles.slice(1, 4).map((v) => icon(v, 13)))
          : null,
        item.place
          ? el(
              'button',
              {
                type: 'button',
                className: item.pinned ? 'pin on' : 'pin',
                title: item.pinned ? 'Odebrat z oblíbených' : 'Uložit do oblíbených',
                'aria-label': item.pinned ? 'Odebrat z oblíbených' : 'Uložit do oblíbených',
                onclick: (e: Event) => {
                  e.stopPropagation();
                  o.onTogglePin(item.place!);
                  render();
                },
              },
              icon('star', 15),
            )
          : null,
      );
      list.append(row);
    });
    if (addressNote) list.append(el('li', { className: 'note', role: 'presentation' }, addressNote));
    list.hidden = !items.length && !addressNote;
    input.setAttribute('aria-expanded', String(!list.hidden));
    if (!list.hidden && items.length) input.setAttribute('aria-activedescendant', `${listId}-${active}`);
  };

  const lookup = debounce(async (text: string) => {
    request?.abort();
    request = new AbortController();
    try {
      const hits = await searchAddress(text, request.signal);
      if (input.value.trim() !== text) return;
      addresses = hits;
      addressNote = '';
    } catch (e) {
      if ((e as Error).name === 'AbortError' || input.value.trim() !== text) return;
      addresses = [];
      addressNote = 'Adresy teď nejdou dohledat, zastávky fungují dál.';
    }
    if (document.activeElement === input) render();
  }, 300);

  input.addEventListener('focus', () => {
    active = 0;
    input.select();
    render();
  });
  input.addEventListener('input', () => {
    active = 0;
    addresses = [];
    addressNote = '';
    const text = input.value.trim();
    if (text.length >= 3 && !parseCoordinates(text)) lookup(text);
    render();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length) active = (active + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!list.hidden && items[active]) choose(items[active]);
    } else if (e.key === 'Escape') {
      close();
    }
  });
  // Kliknutí do nabídky nesmí sebrat fokus dřív, než se vybere.
  list.addEventListener('pointerdown', (e) => e.preventDefault());
  input.addEventListener('blur', () => {
    close();
    input.value = current?.name ?? '';
  });

  return {
    element,
    set(place) {
      current = place;
      input.value = place?.name ?? '';
    },
    focus: () => input.focus(),
  };
}
