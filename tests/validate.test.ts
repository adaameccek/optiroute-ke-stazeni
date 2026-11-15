import { describe, expect, it } from 'vitest';
import { clipText, isColor, safeColor, DEFAULT_ENTITY_COLOR } from '../src/core/validate';

describe('isColor / safeColor (obrana proti CSS injekci)', () => {
  it('přijme skutečné barvy', () => {
    for (const c of ['#fff', '#ffffff', '#ffffffff', '#1d7ff0', 'rgb(1,2,3)', 'rgba(1,2,3,0.5)', 'hsl(200,50%,40%)']) {
      expect(isColor(c), c).toBe(true);
    }
  });

  it('odmítne injekci a nesmysly', () => {
    for (const c of [
      '#000;background:url(https://evil/x)',
      'red;position:fixed',
      'url(javascript:alert(1))',
      'expression(alert(1))',
      '#fff}',
      '',
      'not a color',
      null,
      42,
    ]) {
      expect(isColor(c as unknown), String(c)).toBe(false);
    }
  });

  it('safeColor vrátí barvu, nebo default u injekce', () => {
    expect(safeColor('#abc')).toBe('#abc');
    expect(safeColor('#000;background:url(x)')).toBe(DEFAULT_ENTITY_COLOR);
    expect(safeColor(undefined)).toBe(DEFAULT_ENTITY_COLOR);
    expect(safeColor('nesmysl', '#111')).toBe('#111');
  });
});

describe('clipText', () => {
  it('ořízne na délku a koercuje na string', () => {
    expect(clipText('ahoj', 80)).toBe('ahoj');
    expect(clipText('x'.repeat(200), 80).length).toBe(80);
    expect(clipText(123 as unknown)).toBe('');
    expect(clipText(null)).toBe('');
  });
});
