/**
 * Seznam spojení (každé s proužkem cesty na společné časové ose) a rozbalený
 * popis cesty krok za krokem.
 */
import {
  carPoint,
  matchLandmark,
  metroHint,
  positionLabel,
  stepText,
  surfaceExitHint,
  type MetroData,
  type MetroHint,
  type PlatformLandmark,
} from '../core/boarding';
import { haversineKm } from '../core/geo';
import { segments, type Placement } from '../core/ribbon';
import { stepsOf, viewWalkMeters } from '../core/steps';
import type { LatLng } from '../core/types';
import type { JourneyView, LegView, RideView, WalkView } from '../core/view';
import { alertsFor, type Alert, type JourneyAlert } from '../data/alerts';
import { loadStationSchema } from '../data/extras';
import { approachOf, expected, riskyTransfers, statusOf, type Live } from '../data/live';
import type { NearbyStop } from '../worker/protocol';
import { el } from './dom';
import { clock, countdown, dayLabel, distance, duration, plural } from './format';
import { icon } from './icons';
import { stationDiagramSvg } from './stationDiagram';

export interface ResultsContext {
  now: number;
  live: Live;
  /** Zapnutý režim „víc kroků“: u spojení se ukazuje počet kroků. */
  steps: boolean;
  alerts: Alert[];
  metro: MetroData | null;
  landmarks: PlatformLandmark[];
  wheelchair: boolean;
  expanded: string | null;
  selected: string | null;
  axis: (j: JourneyView) => Placement;
  /** Zastávky „kam ještě dojít“ pro rozbalené spojení. */
  nearby: NearbyStop[] | 'loading' | null;
  onToggle: (key: string) => void;
  onNearby: (journey: JourneyView) => void;
  onShare: (journey: JourneyView) => void;
  onShowMap: () => void;
}

const rides = (j: JourneyView): RideView[] => j.legs.filter((l): l is RideView => l.kind === 'ride');

export function lineBadge(ride: RideView): HTMLElement {
  return el(
    'span',
    {
      className: `line line-${ride.vehicle}${ride.substitute ? ' substitute' : ''}`,
      style: `background:${ride.color};color:${ride.textColor}`,
    },
    icon(ride.vehicle, 13),
    ride.line,
  );
}

/** Stav konkrétní jízdy podle živých dat; bez dat se netvrdí nic. */
function liveBadge(ctx: ResultsContext, ride: RideView): HTMLElement | null {
  const { canceled, delaySec } = statusOf(ctx.live, ride);
  if (canceled) return el('span', { className: 'live canceled' }, 'zrušeno');
  if (delaySec === null) return null;
  const min = Math.round(delaySec / 60);
  if (min >= 1) return el('span', { className: 'live late' }, `+${min} min`);
  return el('span', { className: 'live ontime' }, min <= -1 ? `${-min} min napřed` : 'včas');
}

/** Kde je vůz, na který se čeká. */
function approachLine(ctx: ResultsContext, ride: RideView): HTMLElement | null {
  const at = approachOf(ctx.live, ride);
  if (!at || ride.dep < ctx.now - 60) return null;
  return el(
    'p',
    { className: 'approach' },
    el('span', { className: 'pulse', 'aria-hidden': 'true' }),
    `Vůz je teď u zastávky ${at.stop}, k tobě mu ${at.away === 1 ? 'zbývá 1 zastávka' : at.away < 5 ? `zbývají ${at.away} zastávky` : `zbývá ${at.away} zastávek`}.`,
  );
}

/** Rada z režimu „víc kroků“: kam dojít a co dělat, když to nevyjde. */
function stepAdvice(j: JourneyView): HTMLElement | null {
  const all = rides(j);
  const first = all[0];
  if (!j.step || !first) return null;
  const { extraSteps, extraSec, backup } = j.step;
  const min = Math.round(extraSec / 60);
  const arrival = min >= 1 ? `v cíli o ${min} min později` : min <= -1 ? `v cíli o ${-min} min dřív` : 'v cíli stejně';
  // Delší chůze může být na začátku (nastoupit dál) i na konci (vystoupit dřív).
  const walked = (leg: LegView): boolean => leg.kind === 'walk' && (leg.meters ?? 0) >= 250;
  const start = walked(j.legs[0]) ? `Popojdi na ${first.stops[0].name} a nastup až tam` : '';
  const off = all[all.length - 1].stops[all[all.length - 1].stops.length - 1].name;
  const end = walked(j.legs[j.legs.length - 1]) ? `${start ? 'vystup' : 'Vystup'} už na ${off} a zbytek dojdi` : '';
  return el(
    'span',
    { className: 'row advice' },
    el('b', {}, [start, end].filter(Boolean).join(', ') || `Přestup přes ${first.stops[first.stops.length - 1].name} s delší chůzí`),
    `: o ${extraSteps.toLocaleString('cs-CZ')} kroků víc, ${arrival}.`,
    backup && start ? el('small', {}, ` Kdyby ujel, ${backup.line} jede v ${clock(backup.dep)} a budeš tam v ${clock(backup.arrive)}.`) : null,
  );
}

function ribbon(j: JourneyView, ctx: ResultsContext): HTMLElement {
  const place = ctx.axis(j);
  const track = el('span', { className: 'track', style: `flex-basis:${place.width.toFixed(2)}%` });
  for (const seg of segments(j)) {
    if (seg.kind !== 'ride') {
      track.append(el('i', { className: `seg ${seg.kind}`, style: `flex-grow:${seg.sec}` }));
      continue;
    }
    const { ride } = seg;
    track.append(
      el(
        'span',
        {
          className: `seg ride line-${ride.vehicle}${ride.substitute ? ' substitute' : ''}`,
          style: `flex-grow:${seg.sec};background:${ride.color};color:${ride.textColor}`,
        },
        ride.line,
      ),
    );
  }
  return el(
    'span',
    { className: 'ribbon', 'aria-hidden': 'true' },
    el('span', { className: 'lead', style: `flex-basis:${place.left.toFixed(2)}%` }),
    track,
  );
}

/** Totéž slovy pro čtečku obrazovky. */
function spoken(j: JourneyView): string {
  return j.legs
    .flatMap((leg) => (leg.kind === 'ride' ? [`linka ${leg.line}`] : leg.arr - leg.dep >= 90 ? [`pěšky ${duration(leg.arr - leg.dep)}`] : []))
    .join(', ');
}

/** Nejdůležitější problém spojení, aby byl vidět bez rozbalování. */
function cardWarning(j: JourneyView, ctx: ResultsContext, alerts: JourneyAlert[]): HTMLElement | null {
  const warn = (text: string, kind = ''): HTMLElement =>
    el('span', { className: `card-warn ${kind}` }, icon('warning', 14), el('span', {}, text));
  const canceled = rides(j).find((r) => statusOf(ctx.live, r).canceled);
  if (canceled) return warn(`Spoj linky ${canceled.line} v ${clock(canceled.dep)} je zrušený.`, 'bad');
  const risk = [...riskyTransfers(j, ctx.live)][0];
  if (risk !== undefined) {
    const ride = j.legs[risk] as RideView;
    return warn(`Přestup na linku ${ride.line} nejspíš nestihneš.`, 'bad');
  }
  const urgent = alerts.filter((a) => a.urgent);
  if (!urgent.length) return null;
  const more = urgent.length > 1 ? ` a ${plural(urgent.length - 1, 'další', 'další', 'dalších')}` : '';
  return warn(`Linka ${urgent[0].hit.join(', ')}: ${urgent[0].title}${more}`);
}

export function journeyCard(j: JourneyView, ctx: ResultsContext): HTMLElement {
  const first = rides(j)[0];
  const open = ctx.expanded === j.key;
  const day = dayLabel(j.depart, ctx.now);
  const alerts = alertsFor(ctx.alerts, j);
  // „bez přestupu“ už může říkat štítek vlevo, dvakrát ho nepsat.
  const transfers =
    j.rides > 1 ? plural(j.rides - 1, 'přestup', 'přestupy', 'přestupů') : j.rides === 1 && !j.tags.includes('bez přestupu') ? 'bez přestupu' : '';
  const head = el(
    'button',
    { type: 'button', className: 'card-head', 'aria-expanded': String(open), onclick: () => ctx.onToggle(j.key) },
    el(
      'span',
      { className: 'row top' },
      el(
        'span',
        { className: 'times' },
        el('b', {}, clock(j.depart)),
        el('span', { className: 'dash' }, '–'),
        el('b', {}, clock(j.arrive)),
        day ? el('em', { className: 'day' }, day) : null,
      ),
      el('span', { className: 'duration' }, duration(j.arrive - j.depart)),
    ),
    stepAdvice(j),
    first
      ? el(
          'span',
          { className: 'row from' },
          el('span', { className: 'countdown', 'data-depart': String(j.depart) }, countdown(j.depart, ctx.now)),
          el('span', { className: 'from-stop' }, `${clock(expected(ctx.live, first).dep)} z ${first.stops[0].name}`),
          first.stops[0].platform ? el('span', { className: 'platform' }, first.stops[0].platform) : null,
          liveBadge(ctx, first),
        )
      : null,
    ribbon(j, ctx),
    el('span', { className: 'sr-only' }, spoken(j)),
    el(
      'span',
      { className: 'row foot' },
      el('span', { className: 'tags' }, [...(j.step ? [] : j.tags), ctx.steps ? `≈ ${stepsOf(viewWalkMeters(j)).toLocaleString('cs-CZ')} kroků` : ''].filter(Boolean).join(' · ')),
      el('span', { className: 'fare' }, [transfers, j.fare ?? ''].filter(Boolean).join(' · ')),
    ),
    cardWarning(j, ctx, alerts),
  );
  return el(
    'article',
    { className: `card${open ? ' open' : ''}${ctx.selected === j.key ? ' selected' : ''}` },
    head,
    open ? journeyDetail(j, ctx, alerts) : null,
  );
}

/** Kam se jde po vystoupení z jízdy `index`: další pěší úsek, nebo cíl. */
function onwardPoint(j: JourneyView, index: number): LatLng {
  const next = j.legs[index + 1];
  if (next?.kind === 'walk') return next.to;
  if (next?.kind === 'ride') return next.stops[0];
  const last = j.legs[j.legs.length - 1];
  return last.kind === 'walk' ? last.to : last.stops[last.stops.length - 1];
}

export interface Boarding {
  ride: RideView;
  hint: MetroHint;
  boardAt: LatLng | null;
}

/** Rady k vagónu pro všechny jízdy metrem v daném spojení. */
export function boardingFor(
  j: JourneyView,
  metro: MetroData | null,
  wheelchair: boolean,
): Map<number, Boarding> {
  const out = new Map<number, Boarding>();
  if (!metro) return out;
  j.legs.forEach((leg, i) => {
    if (leg.kind !== 'ride' || leg.vehicle !== 'metro') return;
    const alight = leg.stops[leg.stops.length - 1];
    const next = j.legs.slice(i + 1).find((l): l is RideView => l.kind === 'ride');
    const transfer =
      next && next.vehicle === 'metro' ? { platformId: next.stops[0].id, line: next.line } : undefined;
    const hint = metroHint(metro, {
      alightId: alight.id,
      alight,
      from: leg.stops[leg.stops.length - 2],
      target: transfer ? next!.stops[0] : onwardPoint(j, i),
      transfer,
      stepFree: wheelchair,
    });
    if (hint) out.set(i, { ride: leg, hint, boardAt: carPoint(metro, leg.stops[0].id, hint.car) });
  });
  return out;
}

const step = (kind: string, style: string, ...content: Array<Node | string | null | false>): HTMLElement =>
  el('li', { className: `step ${kind}`, style }, el('span', { className: 'rail' }), el('div', {}, ...content));

const stopLine = (time: number, name: string, platform?: string): HTMLElement =>
  el(
    'p',
    { className: 'stop' },
    el('time', {}, clock(time)),
    el('b', {}, name),
    platform ? el('span', { className: 'platform' }, platform) : null,
  );

function walkRow(j: JourneyView, leg: WalkView, i: number, risky: boolean): HTMLElement | null {
  const sec = leg.arr - leg.dep;
  const next = j.legs[i + 1];
  const prev = j.legs[i - 1];
  const transfer = prev?.kind === 'ride' && next?.kind === 'ride';
  const where = next
    ? `na ${leg.to.platform ? `nástupiště ${leg.to.platform}, ` : ''}${leg.to.name}`
    : `do cíle: ${leg.to.name}`;
  if (sec < 45 && !transfer) return null;
  // U metra je v čase i cesta mezi ulicí a nástupištěm, proto trvá déle než samotné metry.
  const metro = !transfer && [prev, next].some((l) => l?.kind === 'ride' && l.vehicle === 'metro');
  return step(
    'walk',
    '',
    el(
      'p',
      {},
      icon('walk', 14),
      ` ${transfer ? 'Přestup' : 'Pěšky'} ${duration(Math.max(60, sec))}`,
      leg.meters ? ` · ${distance(leg.meters)}` : '',
      ` ${where}`,
      metro ? el('small', {}, next ? ' (i s cestou na nástupiště)' : ' (i s cestou ze stanice)') : '',
    ),
    risky ? el('p', { className: 'risk' }, 'Kvůli zpoždění tenhle přestup nejspíš nevyjde. Vyber si pozdější spojení.') : null,
  );
}

function hintBlock(j: JourneyView, b: Boarding, ctx: ResultsContext, i: number): HTMLElement {
  const { hint, ride } = b;
  const alight = ride.stops[ride.stops.length - 1];
  const landmark = matchLandmark(ctx.landmarks, hint.platformId, alight, hint.car, hint.targetKind);
  const goal =
    hint.targetKind === 'transfer' ? `přestup na linku ${hint.exitLabel}` : `výstup ${hint.exitLabel}`;
  const block = el(
    'div',
    { className: 'hint' },
    el(
      'span',
      { className: 'cars', 'aria-hidden': 'true' },
      ...Array.from({ length: hint.carOf }, (_, n) => el('i', { className: n + 1 === hint.car ? 'on' : '' })),
    ),
    el(
      'p',
      {},
      el('b', {}, `Nastup do ${hint.car}. vozu z ${hint.carOf}`),
      hint.position ? ` (${positionLabel(hint.position)})` : '',
    ),
    el('p', { className: 'goal' }, `Nejblíž pro ${goal}.`),
  );
  if (hint.stepFree === 'neni') {
    block.append(el('p', { className: 'warn' }, icon('warning', 14), ' Bezbariérový výstup tu v datech není.'));
  }
  if (landmark) block.append(el('p', {}, `Na nástupišti hledej: ${landmark.landmarkRef}`));
  if (hint.steps.length) {
    block.append(
      el(
        'details',
        { id: `steps-${j.key}-${i}` },
        el('summary', {}, `Cesta stanicí (asi ${duration(Math.max(60, hint.walkSec))})`),
        el('ol', {}, ...hint.steps.map((s) => el('li', {}, stepText(s)))),
      ),
    );
  }
  const diagram = el('div', { className: 'diagram' });
  const details = el(
    'details',
    { id: `diagram-${j.key}-${i}` },
    el('summary', {}, 'Schéma nástupiště'),
    diagram,
  );
  details.addEventListener('toggle', () => {
    if (!details.open || diagram.childNodes.length) return;
    void loadStationSchema(hint.stationId, hint.platformId).then((track) => {
      diagram.innerHTML = track
        ? stationDiagramSvg(track, hint.carOf, hint.car, hint.exitLabel)
        : '<p>Schéma téhle stanice nemám.</p>';
    });
  });
  block.append(details);
  return block;
}

function surfaceRow(j: JourneyView, ride: RideView, i: number): HTMLElement | null {
  if (ride.vehicle !== 'tram' && ride.vehicle !== 'bus' && ride.vehicle !== 'trolleybus') return null;
  const alight = ride.stops[ride.stops.length - 1];
  const target = onwardPoint(j, i);
  if (haversineKm(alight, target) < 0.03) return null;
  const side = surfaceExitHint(ride.stops[ride.stops.length - 2], alight, target);
  return side
    ? el('p', { className: 'hint-line' }, side === 'front' ? 'Sedni si dopředu, po výstupu jdeš po směru jízdy.' : 'Sedni si dozadu, po výstupu se vracíš proti směru jízdy.')
    : null;
}

function rideRow(
  j: JourneyView,
  ride: RideView,
  i: number,
  ctx: ResultsContext,
  boarding: Boarding | undefined,
): HTMLElement {
  const board = ride.stops[0];
  const alight = ride.stops[ride.stops.length - 1];
  const between = ride.stops.slice(1, -1);
  const count = ride.stops.length - 1;
  const from = stopLine(ride.dep, board.name, board.platform);
  if (board.request) from.append(el('span', { className: 'request' }, 'na znamení: mávni'));
  const to = stopLine(ride.arr, alight.name, alight.platform);
  if (alight.request) to.append(el('span', { className: 'request' }, 'na znamení: stiskni tlačítko'));
  return step(
    'ride',
    `--line:${ride.color}`,
    from,
    el(
      'p',
      { className: 'service' },
      lineBadge(ride),
      el('span', {}, `směr ${ride.headsign}`),
      ride.trainName ? el('span', { className: 'muted' }, ride.trainName) : null,
      ride.substitute ? el('span', { className: 'muted' }, 'náhradní doprava') : null,
      liveBadge(ctx, ride),
    ),
    approachLine(ctx, ride),
    boarding ? hintBlock(j, boarding, ctx, i) : surfaceRow(j, ride, i),
    between.length
      ? el(
          'details',
          { id: `stops-${j.key}-${i}` },
          el('summary', {}, `${plural(count, 'zastávka', 'zastávky', 'zastávek')}, ${duration(ride.arr - ride.dep)}`),
          el(
            'ol',
            { className: 'between' },
            ...between.map((s) =>
              el('li', {}, el('time', {}, clock(s.arr)), s.name, s.request ? el('small', {}, 'na znamení') : null),
            ),
          ),
        )
      : el('p', { className: 'muted' }, `1 zastávka, ${duration(ride.arr - ride.dep)}`),
    to,
  );
}

function nearbyBlock(j: JourneyView, ctx: ResultsContext): HTMLElement {
  if (ctx.nearby === null) {
    return el(
      'button',
      { type: 'button', className: 'ghost', onclick: () => ctx.onNearby(j) },
      icon('walk', 15),
      ' Kam ještě jde dojít na zastávku?',
    );
  }
  if (ctx.nearby === 'loading') return el('p', { className: 'muted' }, 'Hledám okolní zastávky…');
  return el(
    'div',
    { className: 'nearby' },
    el('h4', {}, `Abys byl v cíli do ${clock(j.arrive)}, vyjdi nejpozději:`),
    ctx.nearby.length
      ? el(
          'ul',
          {},
          ...ctx.nearby.map((s) =>
            el(
              'li',
              {},
              el('b', {}, clock(s.leaveBy)),
              el(
                'span',
                {},
                `na ${s.name}`,
                s.platform ? el('span', { className: 'platform' }, s.platform) : null,
                el('small', {}, `${duration(Math.max(60, s.walkSec))} pěšky, odjezd ${clock(s.dep)}, ${s.rides > 1 ? plural(s.rides - 1, 'přestup', 'přestupy', 'přestupů') : 'bez přestupu'}`),
              ),
            ),
          ),
        )
      : el('p', { className: 'muted' }, 'Jiná zastávka v okolí to nestihne.'),
  );
}

const alertItem = (a: JourneyAlert): HTMLElement =>
  el(
    'li',
    { className: a.urgent ? 'urgent' : '' },
    el(
      'a',
      { href: a.url, target: '_blank', rel: 'noopener noreferrer' },
      el('b', {}, `${a.hit.length > 1 ? 'Linky' : 'Linka'} ${a.hit.join(', ')}`),
      ` ${a.title}`,
    ),
  );

function alertsBlock(j: JourneyView, alerts: JourneyAlert[]): HTMLElement | null {
  if (!alerts.length) return null;
  const urgent = alerts.filter((a) => a.urgent);
  const rest = alerts.filter((a) => !a.urgent);
  return el(
    'div',
    { className: 'alerts' },
    urgent.length ? el('ul', {}, ...urgent.map(alertItem)) : null,
    rest.length
      ? el(
          'details',
          { id: `alerts-${j.key}` },
          el('summary', {}, `Výluky a omezení na těchto linkách (${rest.length})`),
          el('ul', {}, ...rest.map(alertItem)),
        )
      : null,
  );
}

export function journeyDetail(j: JourneyView, ctx: ResultsContext, alerts: JourneyAlert[]): HTMLElement {
  const boarding = boardingFor(j, ctx.metro, ctx.wheelchair);
  const risky = riskyTransfers(j, ctx.live);
  const steps = el('ol', { className: 'timeline' });
  const start = j.legs[0];
  steps.append(step('end', '', stopLine(j.depart, start.kind === 'walk' ? start.from.name : start.stops[0].name)));
  j.legs.forEach((leg: LegView, i) => {
    if (leg.kind === 'walk') {
      const row = walkRow(j, leg, i, risky.has(i + 1));
      if (row) steps.append(row);
      return;
    }
    const prev = j.legs[i - 1];
    const wait = prev ? leg.dep - prev.arr : 0;
    if (wait >= 120 && i > 1) {
      steps.append(step('wait', '', el('p', {}, icon('clock', 14), ` Počkáš ${duration(wait)}`)));
    }
    steps.append(rideRow(j, leg, i, ctx, boarding.get(i)));
  });
  const end = j.legs[j.legs.length - 1];
  steps.append(step('end last', '', stopLine(j.arrive, end.kind === 'walk' ? end.to.name : end.stops[end.stops.length - 1].name)));
  return el(
    'div',
    { className: 'detail' },
    alertsBlock(j, alerts),
    steps,
    el(
      'div',
      { className: 'actions' },
      el('button', { type: 'button', className: 'ghost map-button', onclick: ctx.onShowMap }, icon('map', 15), ' Na mapě'),
      el('button', { type: 'button', className: 'ghost', onclick: () => ctx.onShare(j) }, icon('link', 15), ' Sdílet'),
    ),
    nearbyBlock(j, ctx),
  );
}
