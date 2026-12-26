/**
 * Jádro workeru bez `self`, aby šlo pouštět i v testech: drží jízdní řád
 * a odpovídá na dotazy z protokolu.
 */
import { buildLive, type BoardRow, type LiveIndex, type TrainRow, type VehicleRow } from '../core/livetrips';
import { latestDepartures, type Access, type SearchOptions } from '../core/raptor';
import { MAX_RIDES, daysFor, plan } from '../core/search';
import { backupFrom, stepJourneys, stepsOf, walkMeters } from '../core/steps';
import { buildStopPlaces } from '../core/stopsearch';
import { decodeTimetable, type Timetable, type TimetableJson } from '../core/timetable';
import { joinViews, toView, walkView, type JourneyView, type PlaceRef } from '../core/view';
import { DETOUR, accessStops } from '../core/walking';
import { pesiKm, water, type WaterData } from '../core/water';
import type { DataMeta, NearbyStop, PlanRequest, WorkerApi, WorkerType } from './protocol';

/** Starší zpoždění už o dnešku nic neříkají (ms). */
const LIVE_MAX_AGE_MS = 5 * 60_000;

export type FetchJson = <T>(url: string, fresh: boolean) => Promise<T>;

export class Engine {
  private tt: Timetable | null = null;
  private meta: DataMeta | null = null;
  private readonly water: WaterData | null;
  private vehicles: VehicleRow[] = [];
  private trains: TrainRow[] = [];
  private boards = new Map<string, BoardRow>();
  private liveIndex: LiveIndex | null = null;
  private liveAt = 0;

  constructor(
    private readonly fetchJson: FetchJson,
    waterRaw: Parameters<typeof water>[0],
  ) {
    this.water = water(waterRaw);
  }

  async handle<T extends WorkerType>(type: T, req: WorkerApi[T]['req']): Promise<WorkerApi[T]['res']> {
    const handler = this[type] as (r: WorkerApi[T]['req']) => Promise<WorkerApi[T]['res']>;
    return handler.call(this, req);
  }

  private timetable(): Timetable {
    if (!this.tt) throw new Error('Jízdní řád ještě není načtený.');
    return this.tt;
  }

  async load(req: WorkerApi['load']['req']): Promise<WorkerApi['load']['res']> {
    const meta = await this.fetchJson<DataMeta>(`${req.base}meta.json`, true);
    if (!this.tt || this.meta?.version !== meta.version) {
      const json = await this.fetchJson<TimetableJson>(req.base + meta.timetable, false);
      this.tt = decodeTimetable(json);
      this.liveIndex = null;
    }
    this.meta = meta;
    return { meta, places: buildStopPlaces(this.tt) };
  }

  async access(req: WorkerApi['access']['req']): Promise<WorkerApi['access']['res']> {
    const tt = this.timetable();
    return accessStops(tt, req.place, req.settings, this.water, req.limit).map((a) => {
      const s = tt.stops[a.stop];
      // Skutečnou pěší trasu je potřeba počítat k východu, ne na nástupiště.
      const to = a.entry ?? { lat: s.lat, lng: s.lng, sec: s.depthSec };
      return { stop: a.stop, sec: a.sec, meters: a.meters, lat: to.lat, lng: to.lng, depthSec: to.sec };
    });
  }

  async plan(req: WorkerApi['plan']['req']): Promise<WorkerApi['plan']['res']> {
    const tt = this.timetable();
    if (!daysFor(tt, req.time).length) return { journeys: [], outOfRange: true };
    if (req.via) return { journeys: this.planVia(req, req.via), outOfRange: false };
    const journeys = plan(tt, {
      access: req.access,
      egress: req.egress,
      time: req.time,
      mode: req.mode,
      slackSec: req.settings.slackSec,
      banned: req.settings.banned,
      wheelchair: req.settings.wheelchair,
      count: req.count,
      live: this.overlay(req.live),
    });
    return { journeys: journeys.map((j) => toView(tt, j, req.from, req.to)), outOfRange: false };
  }

  /** Přes mezizastávku: dvě hledání za sebou, každé i s variantou celé pěšky. */
  private planVia(req: PlanRequest, via: NonNullable<PlanRequest['via']>): JourneyView[] {
    const tt = this.timetable();
    const half = (from: PlaceRef, to: PlaceRef, access: Access[], egress: Access[], time: number, mode: 'dep' | 'arr', count: number): JourneyView[] => {
      const found = plan(tt, {
        access,
        egress,
        time,
        mode,
        count,
        slackSec: req.settings.slackSec,
        banned: req.settings.banned,
        wheelchair: req.settings.wheelchair,
        live: this.overlay(req.live),
      }).map((j) => toView(tt, j, from, to));
      const meters = Math.round(pesiKm(from, to, this.water) * 1000 * DETOUR);
      if (meters <= req.settings.maxMeters) {
        const sec = Math.round(meters / req.settings.speed);
        found.push(walkView(from, to, mode === 'dep' ? time : time - sec, sec, meters));
      }
      return found;
    };
    const join = (a: JourneyView, b: JourneyView): JourneyView => joinViews(a, b, via.place, via.staySec, tt.fares);
    let out: JourneyView[];
    if (req.mode === 'dep') {
      out = half(req.from, via.place, req.access, via.near, req.time, 'dep', req.count).flatMap((a) => {
        const second = half(via.place, req.to, via.near, req.egress, a.arrive + via.staySec, 'dep', 2);
        const b = second.sort((x, y) => x.arrive - y.arrive || y.depart - x.depart)[0];
        return b ? [join(a, b)] : [];
      });
    } else {
      out = half(via.place, req.to, via.near, req.egress, req.time, 'arr', req.count).flatMap((b) => {
        const first = half(req.from, via.place, req.access, via.near, b.depart - via.staySec, 'arr', 2);
        const a = first.sort((x, y) => y.depart - x.depart || x.arrive - y.arrive)[0];
        return a ? [join(a, b)] : [];
      });
    }
    // Zbytečné jsou cesty, které vyjíždějí dřív a dorazí stejně nebo později než jiná.
    const worse = (x: JourneyView): boolean =>
      out.some((y) => y !== x && y.depart >= x.depart && y.arrive <= x.arrive && (y.depart > x.depart || y.arrive < x.arrive || y.rides < x.rides));
    const seen = new Set<string>();
    return out
      .filter((x) => !worse(x) && !seen.has(`${Math.round(x.depart)}-${Math.round(x.arrive)}`) && !!seen.add(`${Math.round(x.depart)}-${Math.round(x.arrive)}`))
      .slice(0, req.count);
  }

  async live(req: WorkerApi['live']['req']): Promise<WorkerApi['live']['res']> {
    const tt = this.timetable();
    if (req.vehicles) this.vehicles = req.vehicles;
    if (req.trains) this.trains = req.trains;
    const oldest = Date.now() / 1000 - 3 * 3600;
    for (const [key, row] of this.boards) if (row.scheduled < oldest) this.boards.delete(key);
    for (const row of req.boards) this.boards.set(`${row.stopId}|${row.line}|${row.scheduled}`, row);
    this.liveIndex = buildLive(tt, this.vehicles, [...this.boards.values()], this.trains);
    this.liveAt = Date.now();
    return [...this.liveIndex.trips];
  }

  private overlay(wanted: boolean): SearchOptions['live'] {
    return wanted && this.liveIndex && Date.now() - this.liveAt < LIVE_MAX_AGE_MS ? this.liveIndex.overlay : undefined;
  }

  private options(settings: WorkerApi['plan']['req']['settings'], time: number, live: boolean): SearchOptions {
    return {
      slackSec: settings.slackSec,
      maxRides: MAX_RIDES,
      banned: new Set(settings.banned),
      wheelchair: !!settings.wheelchair,
      days: daysFor(this.timetable(), time),
      live: this.overlay(live),
    };
  }

  /** Režim „víc kroků“: dál pěšky a pak teprve spoj. */
  async steps(req: WorkerApi['steps']['req']): Promise<WorkerApi['steps']['res']> {
    const tt = this.timetable();
    const o = this.options(req.settings, req.earliest, req.live);
    const onFoot = Math.round(pesiKm(req.from, req.to, this.water) * 1000 * DETOUR);
    if (!o.days.length) return { journeys: [], walkMeters: onFoot };
    const egress: Access[] = req.nearEgress;
    const journeys = stepJourneys(
      tt,
      { access: req.access, egress: req.egress, origin: req.from, dest: req.to, earliest: req.earliest, deadline: req.deadline, baseline: req.baseline },
      o,
    );
    const views = journeys.map((j) => {
      const view = toView(tt, j, req.from, req.to);
      const backup = backupFrom(tt, j, egress, o);
      view.tags = ['víc kroků'];
      view.step = {
        extraSteps: stepsOf(walkMeters(tt, j) - req.baseline.meters),
        extraSec: j.arrive - req.baseline.arrive,
        backup: backup ? { line: tt.routes[backup.route].name, dep: backup.dep, arrive: backup.arrive } : null,
      };
      return view;
    });
    return { journeys: views, walkMeters: onFoot };
  }

  /** Které zastávky v okolí A ještě stihnou cíl a kdy nejpozději vyjít. */
  async nearby(req: WorkerApi['nearby']['req']): Promise<NearbyStop[]> {
    const tt = this.timetable();
    const o = this.options(req.settings, req.arriveBy, req.live);
    if (!o.days.length) return [];
    const latest = latestDepartures(tt, req.arriveBy, req.egress, o);
    // Jedno jméno zastávky stačí jednou: to nástupiště, ze kterého se dá vyjít nejpozději.
    const byName = new Map<string, NearbyStop>();
    for (const a of req.access) {
      const hit = latest.get(a.stop);
      if (!hit) continue;
      const s = tt.stops[a.stop];
      const row: NearbyStop = {
        stopId: s.id,
        name: s.name,
        platform: s.platform,
        lat: s.lat,
        lng: s.lng,
        leaveBy: hit.dep - a.sec,
        dep: hit.dep,
        walkSec: a.sec,
        meters: a.meters,
        rides: hit.rides,
      };
      const known = byName.get(s.name);
      if (!known || row.leaveBy > known.leaveBy) byName.set(s.name, row);
    }
    return [...byName.values()].sort((x, y) => y.leaveBy - x.leaveBy || x.walkSec - y.walkSec).slice(0, 8);
  }
}
