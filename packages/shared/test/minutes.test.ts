import { describe, it, expect } from 'vitest';
import { computeMinutes, elapsedAt, formatClock, periodLabel, gameEventSchema, type GameEvent } from '../src/index.ts';

const cfg = { periods: 4, periodLengthMs: 8 * 60000, overtimeLengthMs: 4 * 60000 };
const GAME = '00000000-0000-4000-8000-000000000001';
const P = (i: number) => `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
let n = 0;
function sub(type: 'SUB_IN' | 'SUB_OUT', pid: string, period: number, clockMs: number, extra: Partial<GameEvent> = {}) {
  n++;
  return gameEventSchema.parse({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, gameId: GAME, type, playerId: pid,
    period, clockMs, recordedAt: new Date(1700000000000 + n).toISOString(), ...extra,
  });
}

describe('elapsedAt', () => {
  it('is monotonic across periods and overtime', () => {
    expect(elapsedAt(cfg, 1, 480000)).toBe(0);
    expect(elapsedAt(cfg, 1, 0)).toBe(480000);
    expect(elapsedAt(cfg, 2, 480000)).toBe(480000);
    expect(elapsedAt(cfg, 5, 240000)).toBe(4 * 480000);
    expect(elapsedAt(cfg, 5, 0)).toBe(4 * 480000 + 240000);
  });
});

describe('computeMinutes', () => {
  it('computes minutes from substitutions and the game clock', () => {
    const ev = [
      sub('SUB_IN', P(1), 1, 480000), sub('SUB_IN', P(2), 1, 480000),
      sub('SUB_OUT', P(1), 1, 180000), sub('SUB_IN', P(3), 1, 180000), // P1 played 5:00
      sub('SUB_OUT', P(3), 2, 480000), // P3 played 3:00 (to end of Q1)
    ];
    const r = computeMinutes(ev, cfg, elapsedAt(cfg, 2, 240000)); // now: Q2 4:00 left
    expect(r.minutesMs.get(P(1))).toBe(300000);
    expect(r.minutesMs.get(P(3))).toBe(180000);
    expect(r.minutesMs.get(P(2))).toBe(480000 + 240000); // still on court
    expect([...r.onCourt]).toEqual([P(2)]);
    expect(r.warnings).toEqual([]);
  });
  it('tolerates incomplete substitution records without inventing time', () => {
    const r = computeMinutes([sub('SUB_OUT', P(4), 1, 200000)], cfg, 480000);
    expect(r.minutesMs.get(P(4))).toBeUndefined();
    expect(r.warnings.length).toBe(1);
  });
  it('ignores voided substitutions', () => {
    const r = computeMinutes([sub('SUB_IN', P(5), 1, 480000, { voidedAt: new Date().toISOString() })], cfg, 480000);
    expect(r.onCourt.size).toBe(0);
  });
});

describe('formatting', () => {
  it('formats clock and periods', () => {
    expect(formatClock(480000)).toBe('8:00');
    expect(formatClock(61000)).toBe('1:01');
    expect(formatClock(9400)).toBe('9.4');
    expect(formatClock(0)).toBe('0:00');
    expect(periodLabel(cfg, 3)).toBe('Q3');
    expect(periodLabel(cfg, 5)).toBe('OT');
    expect(periodLabel(cfg, 6)).toBe('2OT');
    expect(periodLabel({ periods: 2 }, 1)).toBe('H1');
  });
});
