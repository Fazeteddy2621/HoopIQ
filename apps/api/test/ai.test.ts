import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gameEventSchema, type GameEvent, type GameEventType, type SyncOpInput } from '@hoopiq/shared';
import { makeApp, makeClient, makeTeam, type App } from './helpers.ts';
import { uploadFile, waitForStatus, ffmpeg } from './video-helpers.ts';
import { ScriptedProvider, callTool, fail } from './ai-fakes.ts';

const PART = 256 * 1024;
const fixtures = mkdtempSync(path.join(os.tmpdir(), 'hoopiq-ai-fx-'));
const settings = { periods: 4, periodMinutes: 8, overtimeMinutes: 4, foulLimit: 5 };
const ai = new ScriptedProvider();

let app: App;
let plain: App;
let c: Awaited<ReturnType<typeof makeClient>>;
let team: { id: string; currentSeasonId: string };
const P: Record<string, { id: string }> = {};
let gameId = '';
let videoId = '';

let t = Date.parse('2026-12-01T18:00:00Z');
const at = () => new Date((t += 1000)).toISOString();
const op = <const T extends object>(o: T) => ({ opId: randomUUID(), createdAt: at(), ...o });
async function sync(ops: SyncOpInput[]) {
  const r = await c.call('POST', '/sync', { ops });
  for (const x of r.body.results) if (x.status === 'rejected') throw new Error(JSON.stringify(x));
}
const ev = (type: GameEventType, playerId: string | null, extra: Partial<GameEvent> = {}): GameEvent =>
  gameEventSchema.parse({ id: randomUUID(), gameId, type, playerId, period: 1, clockMs: 400000, recordedAt: at(), ...extra });

async function waitRun(status: string, ms = 60_000) {
  const until = Date.now() + ms;
  for (;;) {
    const r = await c.call('GET', `/videos/${videoId}/analysis`);
    const run = r.body.runs[0];
    if (run?.status === status) return r.body;
    if (Date.now() > until) throw new Error(`run: ${JSON.stringify(run)}`);
    await new Promise((res) => setTimeout(res, 200));
  }
}
const events = async () => (await c.call('GET', `/videos/${videoId}/ai-events`)).body.events as {
  id: string; type: string; status: string; suggestedPlayerId: string | null; identity: string; identityReason: string | null; value: number | null; videoMs: number; trackId: string | null; placement: { period: number; clockMs: number } | null;
}[];
const box = async () => {
  const s = (await c.call('GET', `/teams/${team.id}/stats`)).body.season;
  return { s, p23: s.players.find((p: { playerId: string }) => p.playerId === P['23']!.id)?.totals };
};

/** Every window sees the same three players; a 3-pointer by #23 near 5 s is seen by two overlapping windows. */
ai.vision = (_ctx, frames) => {
  const lo = frames[0]!.videoMs;
  const hi = frames.at(-1)!.videoMs;
  const has = (ms: number) => ms >= lo && ms <= hi;
  const evs: ReturnType<typeof ai.vision>['events'] = [];
  if (has(5000)) evs.push({ type: 'FG3_MADE', team: 'us', player_label: 'A', at_ms: has(5000) && lo > 0 ? 5500 : 5000, confidence: 0.9, turnover_type: null, description: 'Three from the left wing' });
  if (has(3000)) evs.push({ type: 'STL', team: 'us', player_label: 'B', at_ms: 3000, confidence: 0.8, turnover_type: null, description: 'Steal at half court' });
  if (has(12000)) evs.push({ type: 'FG2_MADE', team: 'opp', player_label: 'C', at_ms: 12000, confidence: 0.85, turnover_type: null, description: 'Layup' });
  if (has(15000)) evs.push({ type: 'TOV', team: 'us', player_label: null, at_ms: 15000, confidence: 0.6, turnover_type: 'traveling', description: 'Travel' });
  return {
    players: [
      { label: 'A', team: 'us', jersey_number: '23', jersey_confidence: 0.95, appearance: 'white jersey', first_ms: lo, last_ms: hi },
      { label: 'B', team: 'us', jersey_number: '7', jersey_confidence: 0.9, appearance: 'white jersey', first_ms: lo, last_ms: hi },
      { label: 'C', team: 'opp', jersey_number: '4', jersey_confidence: 0.9, appearance: 'blue jersey', first_ms: lo, last_ms: hi },
    ],
    events: evs, notes: '',
  };
};

beforeAll(async () => {
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=15:duration=20', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=20',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '15', '-c:a', 'aac', '-shortest', path.join(fixtures, 'game.mp4')]);
  const base = { videoDir: mkdtempSync(path.join(os.tmpdir(), 'hoopiq-ai-v-')), uploadPartBytes: PART, queuePrefix: `hoopiq-test-${randomUUID()}` };
  app = await makeApp({ ...base, videoWorker: 'embedded', ai: { ...(await import('../src/config.ts')).config.ai, frameFps: 1, windowFrames: 10, windowOverlap: 2, frameWidth: 320 } }, { ai });
  plain = await makeApp({ ...base, queuePrefix: `hoopiq-test-${randomUUID()}`, ai: { ...(await import('../src/config.ts')).config.ai, provider: 'none' } });
  c = await makeClient(app);
  team = await makeTeam(c);
  for (const [n, name] of [['23', 'Ana'], ['5', 'Bo'], ['11', 'Cy']] as const) {
    P[n] = (await c.call('POST', `/teams/${team.id}/players`, { firstName: name, lastName: 'Test', jerseyNumber: n })).body.player;
  }
  gameId = randomUUID();
  await sync([op({ kind: 'game.create' as const, game: {
    id: gameId, teamId: team.id, seasonId: team.currentSeasonId, opponent: 'Hawks', scheduledAt: '2026-12-01T18:00:00.000Z', settings,
    roster: ['23', '5', '11'].map((n) => ({ playerId: P[n]!.id, starter: true, jerseyNumber: n })),
  } })]);
  videoId = (await uploadFile(app, c, team.id, path.join(fixtures, 'game.mp4'), PART)).id;
  await waitForStatus(c, videoId, 'ready');
}, 120_000);
afterAll(async () => {
  await app.videoDeps.queue.queue.obliterate({ force: true }).catch(() => {});
  await app.close();
  await plain.close();
});

describe('AI when not configured', () => {
  it('says so honestly and does nothing', async () => {
    const pc = await makeClient(plain);
    const st = await pc.call('GET', '/ai/status');
    expect(st.body).toMatchObject({ configured: false, model: null, features: { videoAnalysis: false, chat: false, reports: false } });
    expect(st.body).toMatchObject({ enabled: false });
    expect(st.body.reason).toMatch(/switched off/);
    const pt = await makeTeam(pc);
    const chat = await pc.call('POST', `/teams/${pt.id}/ai/conversations`, { message: 'How did we shoot?' });
    expect([chat.status, chat.body.error]).toEqual([503, 'ai_unavailable']);
    expect((await pc.call('GET', `/teams/${pt.id}/ai/conversations`)).body.conversations).toEqual([]);
    const rep = await pc.call('POST', `/teams/${pt.id}/ai/reports`, { kind: 'team' });
    expect(rep.status).toBe(503);
  });
});

describe('video analysis', () => {
  it('estimates cost and validates a start request', async () => {
    const est = await c.call('GET', `/videos/${videoId}/analysis/estimate`);
    expect(est.body).toMatchObject({ configured: true, startMs: 0, endMs: 20000, windows: 3, frames: 24 });
    expect(est.body.costUsd).toBeGreaterThan(0);
    expect((await c.call('POST', `/videos/${videoId}/analysis`, { ourJersey: 'x', oppJersey: 'blue' })).status).toBe(400);
  });

  it('analyses windows, identifies by jersey only, dedupes overlaps and never touches stats', async () => {
    const r = await c.call('POST', `/videos/${videoId}/analysis`, { ourJersey: 'white with red numbers', oppJersey: 'navy blue' });
    expect(r.status).toBe(202);
    expect((await c.call('POST', `/videos/${videoId}/analysis`, { ourJersey: 'white', oppJersey: 'navy' })).status).toBe(409);
    const done = await waitRun('complete');
    const run = done.runs[0];
    expect(run).toMatchObject({ windowsDone: 3, windowsTotal: 3, framesAnalyzed: 24, provider: 'scripted-test', doneMs: 20000 });
    expect(run.usage).toMatchObject({ requests: 3, inputTokens: 3000 });
    expect(ai.windows.map((w) => [w.frames[0], w.frames.at(-1), w.frames.length])).toEqual([[0, 9000, 10], [8000, 17000, 10], [16000, 19000, 4]]);
    // Not linked to a game yet: the team's active roster, no opponent name.
    expect(ai.windows[0]!.ctx).toMatchObject({ teamName: 'Eagles', opponent: null, ourJersey: 'white with red numbers' });
    expect([...ai.windows[0]!.ctx.rosterNumbers].sort()).toEqual(['11', '23', '5']);
    expect(JSON.stringify(ai.windows[0]!.ctx)).not.toMatch(/Ana|Bo|Cy/); // names never leave the server

    const list = await events();
    const byType = (ty: string) => list.filter((e) => e.type === ty);
    expect(byType('FG3_MADE')).toHaveLength(1); // seen twice, stored once
    expect(byType('FG3_MADE')[0]).toMatchObject({ identity: 'identified', suggestedPlayerId: P['23']!.id, status: 'suggested' });
    expect(byType('STL')[0]).toMatchObject({ identity: 'unidentified', suggestedPlayerId: null, identityReason: 'No single roster player wears #7' });
    expect(byType('OPP_SCORE')[0]).toMatchObject({ identity: 'team', value: 2 });
    expect(byType('TOV')[0]).toMatchObject({ identity: 'unidentified', identityReason: 'Jersey number not legible' });
    expect(done.counts).toMatchObject({ suggested: 4, confirmed: 0, unidentified: 2 });
    // Unverified (flagged) highlights for our plays; the unidentified steal has no player.
    const clips = (await c.call('GET', `/teams/${team.id}/clips`)).body.clips;
    expect(clips.map((x: { eventType: string; verified: boolean; playerId: string | null }) => [x.eventType, x.verified, x.playerId])).toEqual([
      ['STL', false, null], ['FG3_MADE', false, P['23']!.id],
    ]);
    expect(clips[1]).toMatchObject({ category: 'offense', startMs: 0, endMs: 8000 });
    // Nothing reached the official record.
    const g = (await c.call('GET', `/games/${gameId}`)).body;
    expect(g.events ?? []).toHaveLength(0);
  });

  it('confirms into the box score exactly once, respecting final games', async () => {
    await c.call('PATCH', `/videos/${videoId}`, { gameId, version: (await c.call('GET', `/videos/${videoId}`)).body.video.version });
    await c.call('PUT', `/videos/${videoId}/periods`, { periods: [{ period: 1, startMs: 0, endMs: 20000 }] });
    await sync([op({ kind: 'game.state' as const, gameId, clock: { period: 4, clockMs: 0, running: false, anchorAt: 0 }, status: 'final' })]);
    const fg3 = (await events()).find((e) => e.type === 'FG3_MADE')!;
    expect(fg3.placement).toEqual({ period: 1, clockMs: 475000, clockEstimated: true });
    const body = { playerId: P['23']!.id, period: 1, clockMs: 475000 };
    const notFinal = await c.call('POST', `/ai-events/${fg3.id}/confirm`, body);
    expect([notFinal.status, notFinal.body.error]).toEqual([409, 'game_final']);
    expect((await box()).p23?.fg3m ?? 0).toBe(0);

    // Two devices confirm at the same moment: one wins.
    const both = await Promise.all([1, 2].map(() => c.call('POST', `/ai-events/${fg3.id}/confirm`, { ...body, confirmFinal: true })));
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    let b = await box();
    expect(b.p23.fg3m).toBe(1);
    expect(b.s.games[0].ourScore).toBe(3);
    const g = (await c.call('GET', `/games/${gameId}`)).body;
    expect(g.events.filter((e: { source: string }) => e.source === 'ai_confirmed')).toHaveLength(1);
    const clip = (await c.call('GET', `/teams/${team.id}/clips?playerId=${P['23']!.id}`)).body.clips[0];
    expect(clip).toMatchObject({ verified: true, title: '3-pointer — Ana Test (#23)' });

    // Undo the confirmation: the official event is voided (kept for audit) and stats drop back.
    expect((await c.call('POST', `/ai-events/${fg3.id}/reopen`, {})).status).toBe(409);
    expect((await c.call('POST', `/ai-events/${fg3.id}/reopen`, { confirmFinal: true })).status).toBe(200);
    b = await box();
    expect(b.p23?.fg3m ?? 0).toBe(0);
    // ...and it can be confirmed again (counted once, not twice).
    expect((await c.call('POST', `/ai-events/${fg3.id}/confirm`, { ...body, confirmFinal: true })).status).toBe(200);
    b = await box();
    expect(b.p23.fg3m).toBe(1);
    const audit = (await c.call('GET', `/games/${gameId}/audit`)).body;
    expect(JSON.stringify(audit)).toMatch(/AI confirmation undone/);
  });

  it('rejects, corrects players via tracks, and never double counts live-tracked plays', async () => {
    const list = await events();
    const stl = list.find((e) => e.type === 'STL')!;
    const tov = list.find((e) => e.type === 'TOV')!;
    // Correct the unidentified #7 track to Bo (#5, the real number): the suggestion follows.
    const fix = await c.call('PATCH', `/tracks/${stl.trackId}`, { playerId: P['5']!.id });
    expect(fix.body.updatedEvents).toBe(1);
    expect((await events()).find((e) => e.id === stl.id)).toMatchObject({ identity: 'identified', suggestedPlayerId: P['5']!.id });
    // Manual correction on confirm: confirm the steal for Cy instead, and the turnover as a team turnover.
    const s1 = await c.call('POST', `/ai-events/${stl.id}/confirm`, { playerId: P['11']!.id, period: 1, clockMs: 477000, confirmFinal: true });
    expect(s1.body.aiEvent).toMatchObject({ status: 'confirmed', corrected: true, confirmedPlayerId: P['11']!.id });
    const rej = await c.call('POST', `/ai-events/${tov.id}/reject`, { reason: 'Not a travel' });
    expect(rej.body.aiEvent).toMatchObject({ status: 'rejected', rejectReason: 'Not a travel' });
    expect((await c.call('POST', `/ai-events/${tov.id}/confirm`, { playerId: null, period: 1, clockMs: 1, confirmFinal: true })).status).toBe(409);
    const b = await box();
    expect(b.s.team.totals.tov).toBe(0);
    expect(b.s.players.find((p: { playerId: string }) => p.playerId === P['11']!.id).totals.stl).toBe(1);

    // Opponent basket already tracked live at the same moment of the video.
    const opp = list.find((e) => e.type === 'OPP_SCORE')!;
    const live = ev('OPP_SCORE', null, { value: 2, videoMs: 12500, clockMs: 470000 });
    await sync([op({ kind: 'event.record' as const, event: live, confirmFinal: true })]);
    const dup = await c.call('POST', `/ai-events/${opp.id}/confirm`, { playerId: null, period: 1, clockMs: 468000, confirmFinal: true });
    expect([dup.status, dup.body.error]).toEqual([409, 'possible_duplicate']);
    expect(dup.body.details.candidates.map((x: { id: string }) => x.id)).toEqual([live.id]);
    const linked = await c.call('POST', `/ai-events/${opp.id}/confirm`, { playerId: null, period: 1, clockMs: 468000, confirmFinal: true, linkEventId: live.id });
    expect(linked.body).toMatchObject({ linked: true, gameEventId: live.id, aiEvent: { matchedExisting: true, status: 'confirmed' } });
    expect((await box()).s.games[0].oppScore).toBe(2);
  });
});

describe('highlights and reels', () => {
  let reelId = '';
  it('builds a player reel from verified clips only, edits it, and exports a real MP4', async () => {
    const manual = await c.call('POST', `/videos/${videoId}/clips`, { startMs: 14000, endMs: 18000, title: 'Box out', category: 'hustle', playerId: P['23']!.id });
    expect(manual.body.clip.verified).toBe(true);
    const r = await c.call('POST', `/teams/${team.id}/reels`, { kind: 'season', playerId: P['23']!.id });
    expect(r.status).toBe(201);
    reelId = r.body.reel.id;
    expect(r.body.reel.title).toBe('Season — Ana Test');
    expect(r.body.reel.items.map((i: { clip: { title: string } }) => i.clip.title)).toEqual(['3-pointer — Ana Test (#23)', 'Box out']);
    // Reorder + trim + rename in one save.
    const items = r.body.reel.items.map((i: { clipId: string; startMs: number; endMs: number }) => ({ clipId: i.clipId, startMs: i.startMs, endMs: i.endMs })).reverse();
    items[1].startMs = 2000;
    const saved = await c.call('PUT', `/reels/${reelId}`, { version: 1, title: 'Ana — December', items });
    expect(saved.body.reel).toMatchObject({ title: 'Ana — December', version: 2, durationMs: 4000 + 6000 });
    expect((await c.call('PUT', `/reels/${reelId}`, { version: 1, title: 'stale' })).status).toBe(409);
    // A clip of another player cannot go into Ana's reel.
    const other = await c.call('POST', `/videos/${videoId}/clips`, { startMs: 1000, endMs: 4000, title: 'Bo drive', playerId: P['5']!.id });
    const bad = await c.call('PUT', `/reels/${reelId}`, { version: 2, items: [...items, { clipId: other.body.clip.id, startMs: 1000, endMs: 4000 }] });
    expect(bad.status).toBe(400);
    const past = await c.call('PUT', `/reels/${reelId}`, { version: 2, items: [{ ...items[0], endMs: 25000 }] });
    expect(past.body.message).toMatch(/past the end/);

    expect((await c.call('POST', `/reels/${reelId}/export`)).status).toBe(202);
    const until = Date.now() + 60_000;
    let reel;
    do {
      await new Promise((res) => setTimeout(res, 300));
      reel = (await c.call('GET', `/reels/${reelId}`)).body.reel;
    } while (reel.exportStatus !== 'ready' && reel.exportStatus !== 'failed' && Date.now() < until);
    expect(reel).toMatchObject({ exportStatus: 'ready', hasExport: true, exportStale: false });
    const dl = await app.inject({ method: 'GET', url: `/api/reels/${reelId}/download`, cookies: { hoopiq_session: c.cookie } });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-disposition']).toContain('Ana-December.mp4');
    const file = path.join(fixtures, 'reel.mp4');
    writeFileSync(file, dl.rawPayload);
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,width,height', '-of', 'json', file]).toString());
    expect(Number(probe.format.duration)).toBeGreaterThan(9.5);
    expect(Number(probe.format.duration)).toBeLessThan(10.6);
    expect(probe.streams.map((s: { codec_name: string }) => s.codec_name).sort()).toEqual(['aac', 'h264']);
    expect(probe.streams.find((s: { width?: number }) => s.width)).toMatchObject({ width: 1280, height: 720 });
    // Editing makes the export stale.
    const edited = await c.call('PUT', `/reels/${reelId}`, { version: 2, title: 'Ana — Dec' });
    expect(edited.body.reel.exportStale).toBe(true);
  }, 90_000);

  it('team reels may include flagged unverified clips; player reels may not', async () => {
    expect((await c.call('POST', `/teams/${team.id}/reels`, { kind: 'best', playerId: P['23']!.id, includeUnverified: true })).status).toBe(400);
    const r = await c.call('POST', `/teams/${team.id}/reels`, { kind: 'complete_game', gameId });
    expect(r.body.reel.playerId).toBeNull();
    expect(r.body.reel.items.length).toBeGreaterThanOrEqual(3);
    expect((await c.call('DELETE', `/reels/${r.body.reel.id}`, { confirm: true })).body.deleted).toBe(true);
  });
});

describe('film breakdown, chat and reports', () => {
  it('breaks a player down from the official record with video links', async () => {
    const f = (await c.call('GET', `/players/${P['23']!.id}/film`)).body;
    expect(f.offense.shooting.threePoint).toEqual({ made: 1, attempts: 1 });
    expect(f.offense.plays[0].link).toBe(`/hoopiq/videos/${videoId}?t=5000`);
    expect(f.playsWithVideo).toBe(1);
  });

  it('answers from tools, strips links it did not get from them, and keeps failures visible', async () => {
    const fake = `/hoopiq/videos/${randomUUID()}?t=1`;
    ai.agent = async (tools) => {
      const status = await callTool(tools, 'get_video_analysis_status', {});
      const evs = await callTool(tools, 'get_ai_events', { status: 'confirmed' });
      const stats = await callTool(tools, 'get_team_season_stats', {});
      const link = JSON.parse(evs).find((e: { type: string }) => e.type === 'FG3_MADE').link;
      expect(JSON.parse(status)[0].aiAnalysis[0]).toMatchObject({ status: 'complete', range: '0:00-0:20' });
      expect(JSON.parse(stats).ppg).toBe(3);
      return { text: `Ana hit [a three](${link}) and [a dunk](${fake}).`, outputs: [status, evs, stats], used: ['get_video_analysis_status', 'get_ai_events', 'get_team_season_stats'] };
    };
    const r = await c.call('POST', `/teams/${team.id}/ai/conversations`, { message: 'What did Ana do?' });
    expect(r.status).toBe(201);
    const answer = r.body.messages[1];
    expect(answer.content).toBe(`Ana hit [a three](/hoopiq/videos/${videoId}?t=5000) and a dunk.`);
    expect(answer.citations).toEqual([{ href: `/hoopiq/videos/${videoId}?t=5000`, label: 'a three' }]);
    expect(answer.transcript).toBeUndefined();

    ai.agent = async () => fail('Could not reach the AI service. It will be retried.', true);
    const second = await c.call('POST', `/ai/conversations/${r.body.conversation.id}/messages`, { message: 'And Bo?' });
    expect(second.body.messages.slice(2).map((m: { role: string; status: string }) => [m.role, m.status])).toEqual([['user', 'complete'], ['assistant', 'error']]);
    expect(second.body.messages[3].error).toMatch(/Could not reach/);

    const stranger = await makeClient(app);
    expect((await stranger.call('GET', `/ai/conversations/${r.body.conversation.id}`)).status).toBe(404);
  });

  it('tools are confined to the team', async () => {
    const other = await makeTeam(c, 'Other');
    const p = (await c.call('POST', `/teams/${other.id}/players`, { firstName: 'X', lastName: 'Y', jerseyNumber: '1' })).body.player;
    const { teamTools } = await import('../src/ai/tools.ts');
    const tools = teamTools(app.videoDeps.db, team.id);
    await expect(callTool(tools, 'get_player_stats', { player_id: p.id })).rejects.toThrow(/No player/);
    await expect(callTool(tools, 'get_game_box_score', { game_id: randomUUID() })).rejects.toThrow(/No game/);
  });

  it('stores generated reports with their grounding', async () => {
    ai.agent = async (tools) => {
      const f = await callTool(tools, 'get_film_breakdown', { player_id: P['23']!.id });
      return { text: `Summary. [Three](/hoopiq/videos/${videoId}?t=5000)`, outputs: [f], used: ['get_film_breakdown'] };
    };
    const r = await c.call('POST', `/teams/${team.id}/ai/reports`, { kind: 'player', playerId: P['23']!.id });
    expect(r.status).toBe(201);
    expect(r.body.report).toMatchObject({ title: 'Player report — Ana Test', kind: 'player', toolsUsed: ['get_film_breakdown'] });
    expect(r.body.report.citations).toHaveLength(1);
    ai.agent = async () => fail('The AI service declined to answer this question.');
    const bad = await c.call('POST', `/teams/${team.id}/ai/reports`, { kind: 'team' });
    expect([bad.status, bad.body.error]).toEqual([502, 'ai_error']);
    expect((await c.call('GET', `/teams/${team.id}/ai/reports`)).body.reports).toHaveLength(1);
  });
});

describe('analysis failures', () => {
  it('records a failure honestly and resumes without re-analysing finished windows', async () => {
    ai.windows = [];
    const okVision = ai.vision;
    ai.vision = (ctx, frames, call) => (call === 2 ? fail('The AI service declined to analyse this part of the video.') : okVision(ctx, frames, call));
    const start = await c.call('POST', `/videos/${videoId}/analysis`, { startMs: 0, endMs: 20000, ourJersey: 'white', oppJersey: 'navy' });
    const failed = await waitRun('failed');
    expect(failed.runs[0]).toMatchObject({ windowsDone: 1, error: 'The AI service declined to analyse this part of the video.' });
    ai.vision = okVision;
    expect((await c.call('POST', `/ai-runs/${start.body.run.id}/retry`)).status).toBe(200);
    const done = await waitRun('complete');
    expect(done.runs[0].windowsDone).toBe(3);
    expect(ai.windows.map((w) => w.frames[0])).toEqual([0, 8000, 8000, 16000]);
  });
});
