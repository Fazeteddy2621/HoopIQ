import { describe, it, expect } from 'vitest';
import {
  initialClock, startClock, stopClock, remainingMs, setClock, nextPeriod, periodConfig, isHalftimeAfter,
  deriveLiveState, gameEventSchema, syncOpSchema, type GameEventType,
} from '../src/index.ts';

const settings = { periods: 4, periodMinutes: 8, overtimeMinutes: 4, foulLimit: 5 };
const cfg = periodConfig(settings);

describe('clock', () => {
  it('derives remaining time from the anchor, so refresh/restart resumes correctly', () => {
    let c = initialClock(cfg, 1000);
    expect(c).toMatchObject({ period: 1, clockMs: 480000, running: false });
    c = startClock(c, 1000);
    expect(remainingMs(c, 1000 + 61000)).toBe(419000);
    c = stopClock(c, 1000 + 61000);
    expect(c.running).toBe(false);
    expect(remainingMs(c, 999999999)).toBe(419000); // stopped clock does not move
  });
  it('never goes below zero and cannot start at zero', () => {
    const c = startClock(initialClock(cfg, 0), 0);
    expect(remainingMs(c, 10 * 60000)).toBe(0);
    const z = setClock(c, 0, cfg, 1);
    expect(startClock(z, 2).running).toBe(false);
  });
  it('clamps manual corrections to the period length', () => {
    const c = initialClock(cfg, 0);
    expect(setClock(c, 999999, cfg).clockMs).toBe(480000);
    expect(setClock(c, -5, cfg).clockMs).toBe(0);
  });
  it('advances periods into overtime with the OT length', () => {
    let c = initialClock(cfg, 0);
    for (let i = 0; i < 4; i++) c = nextPeriod(c, cfg, 0);
    expect(c).toMatchObject({ period: 5, clockMs: 240000, running: false });
    expect(isHalftimeAfter(cfg, 2)).toBe(true);
    expect(isHalftimeAfter(cfg, 1)).toBe(false);
  });
});

describe('deriveLiveState', () => {
  const G = '00000000-0000-4000-8000-000000000001';
  const A = '00000000-0000-4000-8000-0000000000a1';
  let n = 0;
  const ev = (type: GameEventType, playerId: string | null, period = 1, clockMs = 480000) => gameEventSchema.parse({
    id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, gameId: G, type, playerId, period, clockMs,
    recordedAt: new Date(1700000000000 + n).toISOString(),
  });
  it('tracks fouls, foul-outs, team fouls per period, and minutes overrides', () => {
    const events = [ev('SUB_IN', A), ...Array.from({ length: 5 }, () => ev('PF', A)), ev('PF', null, 2)];
    const clock = { period: 1, clockMs: 300000, running: false, anchorAt: 0 };
    const s = deriveLiveState(events, settings, clock);
    expect(s.fouls.get(A)).toBe(5);
    expect(s.fouledOut.has(A)).toBe(true);
    expect(s.teamFoulsThisPeriod).toBe(5);
    expect(s.minutes.minutesMs.get(A)).toBe(180000);
    const o = deriveLiveState(events, settings, clock, new Map([[A, 600000]]));
    expect(o.minutes.minutesMs.get(A)).toBe(600000);
  });
});

describe('sync op schema', () => {
  it('accepts valid ops and rejects malformed ones', () => {
    const ok = syncOpSchema.safeParse({
      opId: crypto.randomUUID(), createdAt: new Date().toISOString(), kind: 'game.state',
      gameId: crypto.randomUUID(), clock: { period: 1, clockMs: 1000, running: true, anchorAt: Date.now() }, status: 'live',
    });
    expect(ok.success).toBe(true);
    const bad = syncOpSchema.safeParse({ opId: 'nope', createdAt: 'x', kind: 'event.void', gameId: 'x', eventId: 'y', reason: '' });
    expect(bad.success).toBe(false);
    const unknownKind = syncOpSchema.safeParse({ opId: crypto.randomUUID(), createdAt: new Date().toISOString(), kind: 'game.delete' });
    expect(unknownKind.success).toBe(false);
  });
});
