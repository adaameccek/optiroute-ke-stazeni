import { describe, expect, it } from 'vitest';
import { describeSteps } from '../src/core/directions';

const step = (distance: number, name: string, type: string, modifier?: string, bearing_after = 0) => ({ distance, name, maneuver: { type, modifier, bearing_after } });

describe('pokyny pro chůzi', () => {
  it('začne světovou stranou, pak doleva a doprava s ulicí', () => {
    const d = describeSteps([
      step(80, 'Lidická', 'depart', undefined, 92),
      step(120, 'Anglická', 'turn', 'left'),
      step(60, '', 'end of road', 'right'),
      step(0, '', 'arrive', 'left'),
    ]);
    expect(d.map((x) => x.text)).toEqual(['Vyjdi na východ (Lidická)', 'Doleva (Anglická)', 'Na konci doprava', 'Cíl máš vlevo']);
    expect(d[1].meters).toBe(120);
  });

  it('drobné úkroky a přejmenování v přímém směru sloučí', () => {
    const d = describeSteps([
      step(100, 'Vinohradská', 'depart', undefined, 0),
      step(8, '', 'turn', 'slight left'),
      step(50, 'Vinohradská', 'new name', 'straight'),
    ]);
    expect(d).toEqual([{ text: 'Vyjdi na sever (Vinohradská)', meters: 158 }]);
  });
});
