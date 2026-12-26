/** Pokyny pro chůzi slovy: z manévrů OSRM na „doleva, doprava, rovně“. */

export interface RawStep {
  distance: number;
  name: string;
  maneuver: { type: string; modifier?: string; bearing_after?: number };
}

export interface Direction {
  text: string;
  meters: number;
}

const COMPASS = ['sever', 'severovýchod', 'východ', 'jihovýchod', 'jih', 'jihozápad', 'západ', 'severozápad'];

const TURN: Record<string, string> = {
  left: 'Doleva',
  right: 'Doprava',
  'slight left': 'Mírně doleva',
  'slight right': 'Mírně doprava',
  'sharp left': 'Ostře doleva',
  'sharp right': 'Ostře doprava',
  straight: 'Rovně',
  uturn: 'Otoč se',
};

/** Kratší kus chodníku nemá smysl hlásit zvlášť (m). */
const SHORT_M = 15;

function phrase(step: RawStep, first: boolean): string {
  const { type, modifier = 'straight', bearing_after: bearing = 0 } = step.maneuver;
  if (first || type === 'depart') return `Vyjdi na ${COMPASS[Math.round(bearing / 45) % 8]}`;
  const turn = TURN[modifier] ?? 'Rovně';
  if (type === 'end of road') return `Na konci ${turn.toLowerCase()}`;
  if (type === 'fork') return modifier.includes('left') ? 'Drž se vlevo' : modifier.includes('right') ? 'Drž se vpravo' : 'Rovně';
  if (type === 'roundabout' || type === 'rotary') return 'Obejdi kruhový objezd';
  return turn;
}

export function describeSteps(steps: RawStep[]): Direction[] {
  const out: Array<Direction & { name: string }> = [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.maneuver.type === 'arrive') {
      const side = s.maneuver.modifier?.includes('left') ? 'vlevo' : s.maneuver.modifier?.includes('right') ? 'vpravo' : '';
      if (side) out.push({ text: `Cíl máš ${side}`, meters: 0, name: '' });
      continue;
    }
    const text = phrase(s, out.length === 0);
    const last = out[out.length - 1];
    // Krátké úkroky a přejmenování téže ulice v přímém směru se jen přičtou.
    if (last && (s.distance < SHORT_M || (text === 'Rovně' && (!s.name || s.name === last.name)))) {
      last.meters += s.distance;
      continue;
    }
    out.push({ text: s.name ? `${text} (${s.name})` : text, meters: s.distance, name: s.name });
  }
  return out.map(({ text, meters }) => ({ text, meters: Math.round(meters) }));
}
