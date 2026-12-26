/** Nastavení: jen to, co mění výsledek hledání, a vzhled. */
import type { Vehicle } from '../core/timetable';
import type { Prefs } from '../state/prefs';
import { el } from './dom';
import { icon } from './icons';

const VEHICLES: Array<[Vehicle, string]> = [
  ['metro', 'Metro'],
  ['tram', 'Tramvaj'],
  ['bus', 'Autobus'],
  ['train', 'Vlak'],
  ['trolleybus', 'Trolejbus'],
  ['ferry', 'Přívoz'],
  ['funicular', 'Lanovka'],
];

/** Otevře dialog; `onChange` se volá po každé změně, `search` = mění výsledky. */
export function openSettings(prefs: Prefs, onChange: (search: boolean) => void): void {
  const choice = <T extends string | number>(
    label: string,
    value: T,
    options: Array<[T, string]>,
    set: (v: T) => void,
    search = true,
  ): HTMLElement => {
    const select = el(
      'select',
      {},
      ...options.map(([v, text]) => el('option', { value: String(v), selected: v === value }, text)),
    );
    select.addEventListener('change', () => {
      const picked = options.find(([v]) => String(v) === select.value);
      if (picked) {
        set(picked[0]);
        onChange(search);
      }
    });
    return el('label', { className: 'field' }, el('span', {}, label), select);
  };

  const check = (label: Array<Node | string>, checked: boolean, set: (v: boolean) => void): HTMLElement => {
    const box = el('input', { type: 'checkbox', checked });
    box.addEventListener('change', () => {
      set(box.checked);
      onChange(true);
    });
    return el('label', { className: 'check' }, box, ...label);
  };

  /** Vlastní rychlost chůze: posuvník v km/h, uložená je v m/s. */
  const pace = (): HTMLElement => {
    const kmh = (v: number): string => `${v.toFixed(1).replace('.', ',')} km/h`;
    const out = el('b', {}, kmh(prefs.speed * 3.6));
    const range = el('input', { type: 'range', min: '3', max: '7.5', step: '0.1', value: (prefs.speed * 3.6).toFixed(1), 'aria-label': 'Rychlost chůze v km/h' });
    range.addEventListener('input', () => (out.textContent = kmh(Number(range.value))));
    range.addEventListener('change', () => {
      prefs.speed = Number(range.value) / 3.6;
      onChange(true);
    });
    return el('label', { className: 'field pace' }, el('span', {}, 'Chodím ', out), range);
  };

  const dialog = el('dialog', { className: 'settings', 'aria-label': 'Nastavení' });
  dialog.append(
    el(
      'div',
      { className: 'dialog-head' },
      el('h2', {}, 'Nastavení'),
      el('button', { type: 'button', className: 'icon-button', 'aria-label': 'Zavřít', onclick: () => dialog.close() }, icon('close', 18)),
    ),
    pace(),
    choice('Na zastávku dojdu nejvýš', prefs.maxMeters, [[500, '500 m'], [1000, '1 km'], [1500, '1,5 km'], [2500, '2,5 km']], (v) => (prefs.maxMeters = v)),
    choice('Rezerva na přestup', prefs.slackSec, [[0, 'žádná, dobíhám'], [30, 'půl minuty'], [120, '2 minuty'], [300, '5 minut']], (v) => (prefs.slackSec = v)),
    el(
      'fieldset',
      {},
      el('legend', {}, 'Jezdím'),
      ...VEHICLES.map(([v, text]) =>
        check([icon(v, 15), ` ${text}`], !prefs.banned.includes(v), (on) => {
          prefs.banned = on ? prefs.banned.filter((x) => x !== v) : [...prefs.banned, v];
        }),
      ),
    ),
    check(['Jen bezbariérové spoje a výstupy'], prefs.wheelchair, (v) => (prefs.wheelchair = v)),
    choice('Vzhled', prefs.theme, [['auto', 'podle zařízení'], ['light', 'světlý'], ['dark', 'tmavý']], (v) => (prefs.theme = v), false),
  );
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
  document.body.append(dialog);
  dialog.showModal();
}
