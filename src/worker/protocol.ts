/** Zprávy mezi obrazovkou a výpočetním workerem. */
import type { Access } from '../core/raptor';
import type { StopPlace } from '../core/stopsearch';
import type { Vehicle } from '../core/timetable';
import type { JourneyView, PlaceRef } from '../core/view';
import type { WalkSettings } from '../core/walking';

export interface DataMeta {
  format: number;
  version: string;
  built: string;
  feedModified: string;
  feedStart: string;
  feedEnd: string;
  firstDay: string;
  lastDay: string;
  timetable: string;
  timetableBytes: number;
  metro: string;
  shapes: string;
}

export interface AccessCandidate extends Access {
  lat: number;
  lng: number;
  /** Sekundy z ulice na nástupiště (metro). */
  depthSec: number;
}

export interface SearchSettings extends WalkSettings {
  slackSec: number;
  banned: Vehicle[];
}

export interface PlanRequest {
  from: PlaceRef;
  to: PlaceRef;
  access: Access[];
  egress: Access[];
  time: number;
  mode: 'dep' | 'arr';
  settings: SearchSettings;
  count: number;
}

export interface PlanResult {
  journeys: JourneyView[];
  /** Hledaný čas leží mimo dny, které data pokrývají. */
  outOfRange: boolean;
}

export interface NearbyStop {
  stopId: string;
  name: string;
  platform: string;
  lat: number;
  lng: number;
  /** Nejpozději vyjít z bodu A (epoch s). */
  leaveBy: number;
  /** Nejpozdější odjezd ze zastávky (epoch s). */
  dep: number;
  walkSec: number;
  meters: number;
  rides: number;
}

export interface WorkerApi {
  load: { req: { base: string }; res: { meta: DataMeta; places: StopPlace[] } };
  access: { req: { place: PlaceRef; settings: SearchSettings }; res: AccessCandidate[] };
  plan: { req: PlanRequest; res: PlanResult };
  nearby: {
    req: { access: Access[]; egress: Access[]; arriveBy: number; settings: SearchSettings };
    res: NearbyStop[];
  };
}

export type WorkerType = keyof WorkerApi;

export interface WorkerCall<T extends WorkerType = WorkerType> {
  id: number;
  type: T;
  req: WorkerApi[T]['req'];
}

export type WorkerReply =
  | { id: number; ok: true; res: unknown }
  | { id: number; ok: false; error: string };
