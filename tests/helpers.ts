import { decodeTimetable, type Timetable, type TimetableJson } from '../src/core/timetable';
import { msFromPragueLocal } from '../src/core/time';
import fixture from './fixtures/mini-tt.json';

/** Vymyšlená síť z tests/fixtures/make_fixture.py (březen a duben 2026). */
export function mini(): Timetable {
  return decodeTimetable(fixture as unknown as TimetableJson);
}

/** Epoch sekundy pražského času. */
export function at(month: number, day: number, hour: number, minute = 0): number {
  return msFromPragueLocal(2026, month, day, hour, minute) / 1000;
}

export const PLACES = {
  alfa: { lat: 50.08, lng: 14.3999 },
  delta: { lat: 50.08, lng: 14.4301 },
  zeta: { lat: 50.1001, lng: 14.42 },
};
