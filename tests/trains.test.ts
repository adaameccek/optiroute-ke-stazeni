import { describe, expect, it } from 'vitest';
// @ts-expect-error čistý JS bez typů
import { compactTrains } from '../api/vlaky.js';
import { trainNumber } from '../src/core/livetrips';

/** Zapisovač protobufu jen pro zkoušku: čísla a vnořené zprávy. */
const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) | 128, ...varint(Math.floor(n / 128))]);
const num = (field: number, value: number): number[] => [...varint(field * 8), ...varint(value)];
const msg = (field: number, ...parts: number[][]): number[] => {
  const body = parts.flat();
  return [...varint(field * 8 + 2), ...varint(body.length), ...body];
};
const str = (field: number, value: string): number[] => msg(field, [...new TextEncoder().encode(value)]);
const float = (field: number, value: number): number[] => [
  ...varint(field * 8 + 5),
  ...new Uint8Array(new Float32Array([value]).buffer),
];

describe('živé vlaky', () => {
  it('z kanálu vezme číslo vlaku, dvě nejbližší zastavení a polohu', () => {
    const now = 1_800_000_000;
    const stop = (seq: number, code: string, at: number) =>
      msg(2, num(1, seq), msg(2, num(2, at)), msg(3, num(2, at + 30)), msg(6, str(1, `czptt:stop:CZ:${code}:board:-:1`)));
    const feed = new Uint8Array([
      ...msg(2, str(1, 'a'), msg(3, msg(1, str(1, 't')), stop(1, '111', now - 900), stop(3, '222', now + 60), stop(5, '333', now + 600), stop(7, '444', now + 900), msg(3, str(1, 'train:1009')))),
      ...msg(2, str(1, 'b'), msg(4, msg(2, float(1, 50.03), float(2, 15.76)), num(5, now - 4), msg(8, str(1, 'train:1009')))),
    ]);
    expect(compactTrains(feed, now)).toEqual([
      { number: '1009', stops: [[3, '222', now + 60, now + 90], [5, '333', now + 600, now + 630]], position: [50.03, 15.76, now - 4] },
    ]);
  });

  it('pozná číslo vlaku v názvu spoje', () => {
    expect(trainNumber('rj 1009, RegioJet')).toBe('1009');
    expect(trainNumber('Os 5817')).toBe('5817');
    expect(trainNumber('')).toBe('');
  });
});
