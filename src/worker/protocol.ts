/** Zprávy mezi obrazovkou a výpočetním workerem. */
import type { BoardRow, LiveTrip, TrainRow, VehicleRow } from '../core/livetrips';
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
  /** Započítat živá zpoždění (hledá se přibližně „teď“). */
  live: boolean;
  /** Mezizastávka: zastávky v jejím okolí a jak dlouho se tam zdržím. */
  via?: { place: PlaceRef; near: Access[]; staySec: number };
}

export interface StepsRequest {
  from: PlaceRef;
  to: PlaceRef;
  /** Kandidáti s velkým dosahem chůze. */
  access: Access[];
  egress: Access[];
  /** Běžné chůze k zastávkám, pro náhradní spoj. */
  nearEgress: Access[];
  earliest: number;
  deadline: number;
  baseline: { meters: number; arrive: number; rides: number };
  settings: SearchSettings;
  live: boolean;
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
  access: { req: { place: PlaceRef; settings: SearchSettings; limit?: number }; res: AccessCandidate[] };
  plan: { req: PlanRequest; res: PlanResult };
  /** `walkMeters` = vlastní odhad celé cesty pěšky (i přes řeku po mostě). */
  steps: { req: StepsRequest; res: { journeys: JourneyView[]; walkMeters: number } };
  /** Nová živá data; vrací, co je o kterém spoji známo (podle klíče spoje). */
  live: { req: { vehicles: VehicleRow[] | null; boards: BoardRow[]; trains?: TrainRow[] | null }; res: Array<[string, LiveTrip]> };
  nearby: {
    req: { access: Access[]; egress: Access[]; arriveBy: number; settings: SearchSettings; live: boolean };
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
