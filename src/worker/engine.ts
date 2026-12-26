/**
 * Jádro workeru bez `self`, aby šlo pouštět i v testech: drží jízdní řád
 * a odpovídá na dotazy z protokolu.
 */
import { latestDepartures, type SearchOptions } from '../core/raptor';
import { MAX_RIDES, daysFor, plan } from '../core/search';
import { buildStopPlaces } from '../core/stopsearch';
import { decodeTimetable, type Timetable, type TimetableJson } from '../core/timetable';
import { toView } from '../core/view';
import { accessStops } from '../core/walking';
import { water, type WaterData } from '../core/water';
import type { DataMeta, NearbyStop, WorkerApi, WorkerType } from './protocol';

export type FetchJson = <T>(url: string, fresh: boolean) => Promise<T>;

export class Engine {
  private tt: Timetable | null = null;
  private meta: DataMeta | null = null;
  private readonly water: WaterData | null;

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
    }
    this.meta = meta;
    return { meta, places: buildStopPlaces(this.tt) };
  }

  async access(req: WorkerApi['access']['req']): Promise<WorkerApi['access']['res']> {
    const tt = this.timetable();
    return accessStops(tt, req.place, req.settings, this.water).map((a) => {
      const s = tt.stops[a.stop];
      // Skutečnou pěší trasu je potřeba počítat k východu, ne na nástupiště.
      const to = a.entry ?? { lat: s.lat, lng: s.lng, sec: s.depthSec };
      return { stop: a.stop, sec: a.sec, meters: a.meters, lat: to.lat, lng: to.lng, depthSec: to.sec };
    });
  }

  async plan(req: WorkerApi['plan']['req']): Promise<WorkerApi['plan']['res']> {
    const tt = this.timetable();
    if (!daysFor(tt, req.time).length) return { journeys: [], outOfRange: true };
    const journeys = plan(tt, {
      access: req.access,
      egress: req.egress,
      time: req.time,
      mode: req.mode,
      slackSec: req.settings.slackSec,
      banned: req.settings.banned,
      wheelchair: req.settings.wheelchair,
      count: req.count,
    });
    return { journeys: journeys.map((j) => toView(tt, j, req.from, req.to)), outOfRange: false };
  }

  /** Které zastávky v okolí A ještě stihnou cíl a kdy nejpozději vyjít. */
  async nearby(req: WorkerApi['nearby']['req']): Promise<NearbyStop[]> {
    const tt = this.timetable();
    const o: SearchOptions = {
      slackSec: req.settings.slackSec,
      maxRides: MAX_RIDES,
      banned: new Set(req.settings.banned),
      wheelchair: !!req.settings.wheelchair,
      days: daysFor(tt, req.arriveBy),
    };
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
