import {
  gameEventSchema, type GameEvent, type GameEventType, type TurnoverType, type ClockState, type SyncOp,
  type GameCreate, type NoteCreate, type GameMeta, initialClock, periodConfig,
} from '@hoopiq/shared';
import { db, type LocalGame, type LocalRosterEntry } from './db.ts';
import { scheduleFlush } from './sync.ts';

/**
 * Write API for the live tracker. Every mutation updates the on-device
 * database AND appends its sync op to the outbox in one IndexedDB transaction,
 * so a change is never shown without also being queued for the server.
 */

const uuid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

type OpBody = SyncOp extends infer O ? (O extends SyncOp ? Omit<O, 'opId' | 'createdAt'> : never) : never;

async function enqueue(gameId: string | null, body: OpBody) {
  const op = { ...body, opId: uuid(), createdAt: nowIso() } as SyncOp;
  await db.outbox.add({ opId: op.opId, gameId, op, status: 'pending', attempts: 0 });
}

function tables() {
  return [db.games, db.events, db.notes, db.outbox] as const;
}

export async function createGame(input: Omit<GameCreate, 'id'> & { rosterInfo: LocalRosterEntry[] }): Promise<string> {
  const id = uuid();
  const { rosterInfo, ...rest } = input;
  const game: GameCreate = { ...rest, id };
  await db.transaction('rw', tables(), async () => {
    await db.games.add({
      id, teamId: game.teamId, seasonId: game.seasonId, opponent: game.opponent, scheduledAt: game.scheduledAt,
      location: game.location, homeAway: game.homeAway, info: game.info, settings: game.settings, status: 'scheduled',
      clock: initialClock(periodConfig(game.settings)), version: 1, roster: rosterInfo, localUpdatedAt: Date.now(),
    });
    await enqueue(id, { kind: 'game.create', game });
    // Starters begin on court at tip-off: record their entry at the start of period 1.
    const len = periodConfig(game.settings).periodLengthMs;
    const at = nowIso();
    for (const r of rosterInfo.filter((x) => x.starter)) {
      const e = makeEvent(id, 'SUB_IN', r.playerId, 1, len, { recordedAt: at, source: 'manual' });
      await db.events.add(e);
      await enqueue(id, { kind: 'event.record', event: e, confirmFinal: false });
    }
  });
  scheduleFlush();
  return id;
}

function makeEvent(gameId: string, type: GameEventType, playerId: string | null, period: number, clockMs: number, extra: Partial<GameEvent> = {}): GameEvent {
  return gameEventSchema.parse({
    id: uuid(), gameId, type, playerId, period, clockMs: Math.max(0, Math.round(clockMs)), recordedAt: nowIso(), ...extra,
  });
}

export interface RecordInput {
  type: GameEventType;
  playerId: string | null;
  period: number;
  clockMs: number;
  turnoverType?: TurnoverType | null;
  value?: number | null;
  team?: 'us' | 'opp' | null;
  correctsEventId?: string | null;
  source?: 'live' | 'manual';
}

async function isFinal(gameId: string) {
  return (await db.games.get(gameId))?.status === 'final';
}

/** Record one or more events atomically (e.g. a substitution = SUB_OUT + SUB_IN). */
export async function recordEvents(gameId: string, inputs: RecordInput[]): Promise<GameEvent[]> {
  const out: GameEvent[] = [];
  await db.transaction('rw', tables(), async () => {
    const confirmFinal = await isFinal(gameId);
    // Events recorded together (e.g. SUB_OUT + SUB_IN) share a timestamp so Undo treats them as one action.
    const recordedAt = nowIso();
    for (const i of inputs) {
      const e = makeEvent(gameId, i.type, i.playerId, i.period, i.clockMs, {
        recordedAt,
        turnoverType: i.type === 'TOV' ? i.turnoverType ?? 'unknown' : null,
        value: i.value ?? null, team: i.team ?? null, correctsEventId: i.correctsEventId ?? null, source: i.source ?? 'live',
      });
      await db.events.add(e);
      await enqueue(gameId, { kind: 'event.record', event: e, confirmFinal });
      out.push(e);
    }
    // The first play recorded for a scheduled game means the game is under way.
    const g = await db.games.get(gameId);
    if (g?.status === 'scheduled') {
      await db.games.update(gameId, { status: 'live', localUpdatedAt: Date.now() });
      await enqueue(gameId, { kind: 'game.state', gameId, clock: g.clock, status: 'live' });
    } else {
      await db.games.update(gameId, { localUpdatedAt: Date.now() });
    }
  });
  scheduleFlush();
  return out;
}

/** Undo: void an event. It stays in history but never counts. */
export async function voidEvent(gameId: string, eventId: string, reason: string) {
  await db.transaction('rw', tables(), async () => {
    const e = await db.events.get(eventId);
    if (!e || e.voidedAt) return;
    await db.events.update(eventId, { voidedAt: nowIso(), voidReason: reason });
    await enqueue(gameId, { kind: 'event.void', gameId, eventId, reason, confirmFinal: await isFinal(gameId) });
  });
  scheduleFlush();
}

/** Correct an event: void the original and record a replacement that references it. */
export async function correctEvent(gameId: string, original: GameEvent, changes: Partial<RecordInput>) {
  await db.transaction('rw', tables(), async () => {
    await voidEvent(gameId, original.id, 'corrected');
    await recordEvents(gameId, [{
      type: changes.type ?? original.type,
      playerId: changes.playerId !== undefined ? changes.playerId : original.playerId,
      period: original.period, clockMs: original.clockMs,
      turnoverType: changes.turnoverType !== undefined ? changes.turnoverType : original.turnoverType,
      value: original.value, team: original.team, correctsEventId: original.id, source: 'manual',
    }]);
  });
}

/**
 * Persist clock/status. Rapid start/stop taps coalesce into one pending op
 * per game so the outbox doesn't fill with clock noise.
 */
export async function saveGameState(gameId: string, clock: ClockState, status?: 'live' | 'final') {
  await db.transaction('rw', tables(), async () => {
    const g = await db.games.get(gameId);
    if (!g) return;
    await db.games.update(gameId, { clock, ...(status ? { status } : {}), localUpdatedAt: Date.now() });
    const last = await db.outbox.where('gameId').equals(gameId).last();
    if (last && last.status === 'pending' && last.op.kind === 'game.state' && !status && !last.op.status) {
      await db.outbox.update(last.seq!, { op: { ...last.op, clock, createdAt: nowIso() } });
    } else {
      await enqueue(gameId, { kind: 'game.state', gameId, clock, ...(status ? { status } : {}) });
    }
  });
  scheduleFlush();
}

/**
 * Edit a game's details (opponent, date, location, home/away). Sent with the version it was based on:
 * if another device changed the game first, the server rejects it as a conflict (never overwrites silently).
 * The local version is bumped so several edits queued offline apply in order.
 */
export async function editGameMeta(gameId: string, patch: GameMeta) {
  await db.transaction('rw', tables(), async () => {
    const g = await db.games.get(gameId);
    if (!g) return;
    await db.games.update(gameId, { ...patch, version: g.version + 1, localUpdatedAt: Date.now() });
    await enqueue(gameId, { kind: 'game.meta', gameId, baseVersion: g.version, patch });
  });
  scheduleFlush();
}

export async function addRosterPlayer(gameId: string, entry: LocalRosterEntry) {
  await db.transaction('rw', tables(), async () => {
    const g = await db.games.get(gameId);
    if (!g || g.roster.some((r) => r.playerId === entry.playerId)) return;
    await db.games.update(gameId, { roster: [...g.roster, entry] });
    await enqueue(gameId, { kind: 'game.roster', gameId, playerId: entry.playerId, jerseyNumber: entry.jerseyNumber, starter: false });
  });
  scheduleFlush();
}

export async function setMinutesOverride(gameId: string, playerId: string, ms: number | null) {
  await db.transaction('rw', tables(), async () => {
    const g = await db.games.get(gameId);
    if (!g) return;
    await db.games.update(gameId, { roster: g.roster.map((r) => (r.playerId === playerId ? { ...r, minutesOverrideMs: ms } : r)) });
    await enqueue(gameId, { kind: 'game.minutes', gameId, playerId, minutesOverrideMs: ms, confirmFinal: g.status === 'final' });
  });
  scheduleFlush();
}

export async function addNote(note: Omit<NoteCreate, 'id' | 'videoId' | 'videoMs'> & Partial<Pick<NoteCreate, 'videoId' | 'videoMs'>>) {
  const n: NoteCreate = { videoId: null, videoMs: null, ...note, id: uuid() };
  await db.transaction('rw', tables(), async () => {
    await db.notes.add({ ...n, createdAt: nowIso() });
    await enqueue(n.gameId, { kind: 'note.create', note: n });
  });
  scheduleFlush();
}

/** Re-send a rejected op after the user confirmed (e.g. editing a final game). */
export async function retryRejected(seq: number, opts: { confirmFinal?: boolean } = {}) {
  const item = await db.outbox.get(seq);
  if (!item) return;
  const op = { ...item.op, opId: uuid() } as SyncOp;
  if (opts.confirmFinal && 'confirmFinal' in op) (op as { confirmFinal: boolean }).confirmFinal = true;
  await db.outbox.update(seq, { op, opId: op.opId, status: 'pending', code: undefined, message: undefined });
  scheduleFlush(0);
}

/** Drop a rejected op and everything queued after it for that game, then reload server truth. */
export async function discardRejected(seq: number): Promise<string | null> {
  const item = await db.outbox.get(seq);
  if (!item) return null;
  if (item.gameId) {
    await db.outbox.where('gameId').equals(item.gameId).filter((o) => (o.seq ?? 0) >= seq).delete();
  } else {
    await db.outbox.delete(seq);
  }
  scheduleFlush(0);
  return item.gameId;
}

export type { LocalGame };
