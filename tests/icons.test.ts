// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { ICON_NAMES, ICON_PATHS, icon, iconOrEmoji, isIconName } from '../src/ui/icons';

const SVG_NS = 'http://www.w3.org/2000/svg';

describe('icon()', () => {
  it('vrací SVG element s výchozí velikostí 16 a lucide atributy', () => {
    const svg = icon('bike');
    expect(svg.namespaceURI).toBe(SVG_NS);
    expect(svg.tagName.toLowerCase()).toBe('svg');
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg.getAttribute('width')).toBe('16');
    expect(svg.getAttribute('height')).toBe('16');
    expect(svg.getAttribute('fill')).toBe('none');
    expect(svg.getAttribute('stroke')).toBe('currentColor');
    expect(svg.getAttribute('stroke-width')).toBe('2');
  });

  it('respektuje volbu size (width/height)', () => {
    const svg = icon('car', { size: 24 });
    expect(svg.getAttribute('width')).toBe('24');
    expect(svg.getAttribute('height')).toBe('24');
  });

  it('bez labelu je dekorativní (aria-hidden, žádná role)', () => {
    const svg = icon('settings');
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.getAttribute('role')).toBeNull();
    expect(svg.querySelector('title')).toBeNull();
  });

  it('s labelem nastaví role="img", aria-label a <title>', () => {
    const svg = icon('bus', { label: 'Autobus' });
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toBe('Autobus');
    expect(svg.getAttribute('aria-hidden')).toBeNull();
    const title = svg.querySelector('title');
    expect(title).not.toBeNull();
    expect(title?.textContent).toBe('Autobus');
    // <title> musí být prvním potomkem (konvence pro čtečky)
    expect(svg.firstElementChild?.tagName.toLowerCase()).toBe('title');
  });

  it('přidá CSS třídu z className', () => {
    const svg = icon('map', { className: 'btn-icon' });
    expect(svg.getAttribute('class')).toBe('btn-icon');
  });

  it('každé jméno z ICON_NAMES vyrenderuje neprázdný vnitřní markup', () => {
    expect(ICON_NAMES.length).toBeGreaterThan(0);
    for (const name of ICON_NAMES) {
      const svg = icon(name);
      expect(svg.innerHTML.length, `ikona "${name}" má prázdný markup`).toBeGreaterThan(0);
      expect(svg.children.length, `ikona "${name}" nemá žádné potomky`).toBeGreaterThan(0);
    }
  });
});

describe('iconOrEmoji()', () => {
  it('pro platné IconName vrací SVG element', () => {
    const node = iconOrEmoji('bike');
    expect(node.namespaceURI).toBe(SVG_NS);
    expect(node.tagName.toLowerCase()).toBe('svg');
  });

  it('pro emoji vrací span.emoji-icon s textem', () => {
    const node = iconOrEmoji('🦄');
    expect(node).toBeInstanceOf(HTMLSpanElement);
    expect(node.classList.contains('emoji-icon')).toBe(true);
    expect(node.textContent).toBe('🦄');
    expect(node.getAttribute('aria-hidden')).toBe('true');
  });
});

describe('isIconName()', () => {
  it('vrací true pro platná jména a false pro ostatní hodnoty', () => {
    expect(isIconName('bike')).toBe(true);
    expect(isIconName('map-pin')).toBe(true);
    for (const name of ICON_NAMES) expect(isIconName(name)).toBe(true);
    expect(isIconName('🦄')).toBe(false);
    expect(isIconName('')).toBe(false);
    expect(isIconName('nonexistent-icon')).toBe(false);
    // Klíče z prototypu objektu nesmí projít
    expect(isIconName('toString')).toBe(false);
    expect(isIconName('constructor')).toBe(false);
  });
});

describe('registr ICON_PATHS', () => {
  it('obsahuje všechna jména z ICON_NAMES s neprázdnými stringy', () => {
    for (const name of ICON_NAMES) {
      expect(typeof ICON_PATHS[name]).toBe('string');
      expect(ICON_PATHS[name].length).toBeGreaterThan(0);
    }
  });
});
