import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { and, asc, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import type { AppConfig } from '../app.ts';
import type { DB } from '../db/client.ts';
import {
  aiRuns, aiEvents, playerTracks, videos, teams, games, gamePlayers, players, videoSegments, type AiUsage,
} from '../db/schema.ts';
import type { Storage } from '../video/storage.ts';
import { run as runTool } from '../video/ffmpeg.ts';
import { AiProviderError, AiUnavailableError, addUsage, type AiProvider, type Frame, type WindowAnalysis } from './provider.ts';
import { syncClipForAiEvent } from './clips.ts';
import { frameTokens } from './index.ts';

export interface AnalyzeDeps { db: DB; config: AppConfig; storage: Storage; ai: AiProvider }

// ───────────── Planning & cost (pure) ─────────────

export interface WindowPlan { index: number; frameTimes: number[] }

/** Frame times sampled every 1/fps seconds, grouped into overlapping windows of `size` frames. */
export function planWindows(startMs: number, endMs: number, fps: number, size: number, overlap: number): WindowPlan[] {
  const step = 1000 / fps;
  const times: number[] = [];
  for (let t = startMs; t < endMs; t += step) times.push(Math.round(t));
  const windows: WindowPlan[] = [];
  const advance = Math.max(1, size - overlap);
  for (let i = 0; i < times.length; i += advance) {
    windows.push({ index: windows.length, frameTimes: times.slice(i, i + size) });
    if (i + size >= times.length) break;
  }
  return windows;
}

/** Text tokens in each request besides the frames (instructions, context, per-frame labels). */
const PROMPT_TOKENS = 1400;
/** Typical output per window (structured result + thinking). An estimate, shown as one. */
const OUTPUT_TOKENS = 1500;

export function estimateCost(config: AppConfig, startMs: number, endMs: number, width: number | null, height: number | null) {
  const ai = config.ai;
  const w = Math.min(ai.frameWidth, width ?? ai.frameWidth);
  const h = Math.round(w * ((height ?? 9) / (width ?? 16)));
  const windows = planWindows(startMs, endMs, ai.frameFps, ai.windowFrames, ai.windowOverlap);
  const frames = windows.reduce((n, wd) => n + wd.frameTimes.length, 0);
  const inputTokens = frames * (frameTokens(config, w, h) + 12) + windows.length * PROMPT_TOKENS;
  const outputTokens = windows.length * OUTPUT_TOKENS;
  const costUsd = inputTokens * ai.inputPricePerMTok / 1e6 + outputTokens * ai.outputPricePerMTok / 1e6;
  return { windows: windows.length, frames, inputTokens, outputTokens, costUsd: Math.round(costUsd * 100) / 100, frameWidth: w, frameHeight: h };
}

// ───────────── Identity (pure) ─────────────

export interface RosterEntry { playerId: string; jerseyNumber: string }
export type Identity = { playerId: string | null; identity: 'identified' | 'unidentified' | 'team'; reason: string | null };

/**
 * Who did it — decided here, not by the model. A roster player is suggested only when our team's
 * jersey number was read with enough confidence and matches exactly one player. Anything else is
 * unidentified and goes to a person. There is deliberately no fallback (no faces, no proximity to the ball).
 */
export function resolveIdentity(
  team: 'us' | 'opp' | 'unknown', jersey: string | null, jerseyConfidence: number | null, roster: RosterEntry[], threshold: number,
): Identity {
  if (team === 'opp') return { playerId: null, identity: 'team', reason: 'Opponent play (opponents are tracked as a team)' };
  if (team === 'unknown') return { playerId: null, identity: 'unidentified', reason: 'Team could not be determined from the uniform' };
  const num = jersey?.trim().replace(/^#/, '') || null;
  if (!num) return { playerId: null, identity: 'unidentified', reason: 'Jersey number not legible' };
  if ((jerseyConfidence ?? 0) < threshold) return { playerId: null, identity: 'unidentified', reason: `Jersey #${num} read with low confidence` };
  const matches = roster.filter((r) => r.jerseyNumber === num);
  if (matches.length !== 1) return { playerId: null, identity: 'unidentified', reason: `No single roster player wears #${num}` };
  return { playerId: matches[0]!.playerId, identity: 'identified', reason: null };
}

/** Same play seen in two overlapping windows: same type, team and jersey within 3 seconds. */
export function isDuplicate(a: { type: string; team: string; jerseyNumber: string | null; videoMs: number }, b: typeof a) {
  return a.type === b.type && a.team === b.team && (a.jerseyNumber ?? '') === (b.jerseyNumber ?? '') && Math.abs(a.videoMs - b.videoMs) <= 3000;
}

// ───────────── The run ─────────────

class RunGone extends Error {}

async function extractFrames(deps: AnalyzeDeps, input: string, times: number[], width: number, dir: string): Promise<Frame[]> {
  const fps = deps.config.ai.frameFps;
  const start = times[0]! / 1000;
  const dur = times.length / fps;
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await runTool(deps.config.ffmpegPath, [
    '-hide_banner', '-loglevel', 'error', '-ss', start.toFixed(3), '-t', dur.toFixed(3), '-i', input,
    '-vf', `fps=${fps},scale=${width}:-2`, '-frames:v', String(times.length), '-q:v', '4', path.join(dir, 'f_%04d.jpg'),
  ]);
  const files = (await readdir(dir)).filter((f) => f.endsWith('.jpg')).sort();
  return Promise.all(files.map(async (f, i) => ({ videoMs: times[i] ?? times.at(-1)!, jpeg: await readFile(path.join(dir, f)) })));
}

/**
 * Analyse a run window by window, resuming from where it stopped. Results are written as each window
 * finishes, so a crash or a provider outage loses at most one window of work and nothing is double-counted.
 */
export async function analyzeRun(deps: AnalyzeDeps, runId: string, attempt: number, maxAttempts: number) {
  const { db, config, storage, ai } = deps;
  const r = await db.query.aiRuns.findFirst({ where: eq(aiRuns.id, runId) });
  if (!r || r.status === 'cancelled' || r.status === 'complete') return;
  const video = await db.query.videos.findFirst({ where: eq(videos.id, r.videoId) });
  if (!video?.storageKey) return;
  const now = () => new Date().toISOString();
  await db.update(aiRuns).set({ status: 'running', attempts: r.attempts + 1, startedAt: r.startedAt ?? now(), error: null, updatedAt: now() }).where(eq(aiRuns.id, runId));

  const team = (await db.query.teams.findFirst({ where: eq(teams.id, r.teamId) }))!;
  const game = video.gameId ? await db.query.games.findFirst({ where: eq(games.id, video.gameId) }) : null;
  const roster: RosterEntry[] = game
    ? await db.select({ playerId: gamePlayers.playerId, jerseyNumber: gamePlayers.jerseyNumber }).from(gamePlayers).where(eq(gamePlayers.gameId, game.id))
    : await db.select({ playerId: players.id, jerseyNumber: players.jerseyNumber }).from(players).where(and(eq(players.teamId, r.teamId), isNull(players.archivedAt)));
  const ctx = {
    teamName: team.name, opponent: game?.opponent ?? null, ourJersey: r.ourJersey, oppJersey: r.oppJersey,
    rosterNumbers: [...new Set(roster.map((x) => x.jerseyNumber))],
  };
  const est = estimateCost(config, r.startMs, r.endMs, video.width, video.height);
  const windows = planWindows(r.startMs, r.endMs, config.ai.frameFps, config.ai.windowFrames, config.ai.windowOverlap);
  const input = await storage.readerInput(video.storageKey);
  const work = await mkdtemp(path.join(os.tmpdir(), 'hoopiq-ai-'));
  let usage: AiUsage = r.usage;
  try {
    for (const w of windows) {
      const cur = await db.query.aiRuns.findFirst({ where: eq(aiRuns.id, runId), columns: { status: true, windowsDone: true } });
      if (!cur || cur.status === 'cancelled') throw new RunGone();
      if (w.index < cur.windowsDone) continue; // already analysed by an earlier attempt
      if (usage.costUsd >= config.ai.maxRunCostUsd) {
        throw new AiProviderError(`Stopped at the cost limit of $${config.ai.maxRunCostUsd} (AI_MAX_RUN_COST_USD). Results so far are kept.`, false);
      }
      const frames = await extractFrames(deps, input, w.frameTimes, est.frameWidth, path.join(work, String(w.index)));
      if (!frames.length) continue;
      const { result, usage: u } = await ai.analyzeWindow(ctx, frames);
      usage = addUsage(usage, u);
      await storeWindow(deps, r, video, roster, w, frames, result, usage);
    }
    await db.update(aiRuns).set({ status: 'complete', finishedAt: now(), doneMs: r.endMs, updatedAt: now() }).where(eq(aiRuns.id, runId));
    await db.update(videoSegments).set({ analysisStatus: 'complete' })
      .where(and(eq(videoSegments.videoId, r.videoId), gte(videoSegments.startMs, r.startMs), lte(videoSegments.endMs, r.endMs)));
  } catch (e) {
    if (e instanceof RunGone) return;
    const retryable = e instanceof AiProviderError ? e.retryable : !(e instanceof AiUnavailableError);
    const final = !retryable || attempt >= maxAttempts;
    const msg = e instanceof Error ? e.message : String(e);
    await db.update(aiRuns).set({
      status: final ? 'failed' : 'running', usage,
      error: final ? msg : `Attempt ${attempt} of ${maxAttempts} failed (${msg}). Retrying automatically.`,
      finishedAt: final ? now() : null, updatedAt: now(),
    }).where(eq(aiRuns.id, runId));
    if (final) return; // recorded honestly; a person can retry from the app
    throw e;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function storeWindow(
  deps: AnalyzeDeps, r: typeof aiRuns.$inferSelect, video: typeof videos.$inferSelect, roster: RosterEntry[],
  w: WindowPlan, frames: Frame[], result: WindowAnalysis, usage: AiUsage,
) {
  const { db, config } = deps;
  const lo = frames[0]!.videoMs;
  const hi = frames.at(-1)!.videoMs;
  const clamp = (ms: number) => Math.min(hi, Math.max(lo, Math.round(ms)));
  await db.transaction(async (tx) => {
    const trackIds = new Map<string, { id: string; jersey: string | null; conf: number | null; team: 'us' | 'opp' | 'unknown' }>();
    for (const p of result.players) {
      const id = resolveIdentity(p.team, p.jersey_number, p.jersey_confidence, roster, config.ai.identityThreshold);
      const [row] = await tx.insert(playerTracks).values({
        runId: r.id, videoId: r.videoId, label: p.label.slice(0, 20), team: p.team,
        jerseyNumber: p.jersey_number?.slice(0, 4) ?? null, jerseyConfidence: clamp01(p.jersey_confidence),
        appearance: p.appearance.slice(0, 200), playerId: id.playerId,
        identity: id.identity === 'identified' ? 'identified' : 'unidentified', identityReason: id.reason,
        firstMs: clamp(p.first_ms), lastMs: Math.max(clamp(p.first_ms), clamp(p.last_ms)),
      }).returning({ id: playerTracks.id });
      trackIds.set(p.label, { id: row!.id, jersey: p.jersey_number, conf: p.jersey_confidence, team: p.team });
    }
    const recent = await tx.select().from(aiEvents)
      .where(and(eq(aiEvents.runId, r.id), gte(aiEvents.videoMs, lo - 5000)))
      .orderBy(asc(aiEvents.videoMs));
    for (const e of result.events) {
      const track = e.player_label ? trackIds.get(e.player_label) : undefined;
      const team = e.team;
      const jersey = track?.jersey ?? null;
      const cand = { type: e.type, team, jerseyNumber: jersey, videoMs: clamp(e.at_ms) };
      if (recent.some((x) => isDuplicate(cand, x))) continue;
      const id = resolveIdentity(team, jersey, track?.conf ?? null, roster, config.ai.identityThreshold);
      const opp = team === 'opp';
      // Opponent made shots map to the team-level OPP_SCORE event; the rest is kept for context only.
      const type = opp && /^(FG2|FG3|FT)_MADE$/.test(e.type) ? 'OPP_SCORE' as const : e.type;
      const value = type === 'OPP_SCORE' ? (e.type === 'FG3_MADE' ? 3 : e.type === 'FG2_MADE' ? 2 : 1) : null;
      const [row] = await tx.insert(aiEvents).values({
        runId: r.id, videoId: r.videoId, teamId: r.teamId, trackId: track?.id ?? null, type, team, videoMs: cand.videoMs,
        confidence: clamp01(e.confidence) ?? 0, jerseyNumber: jersey?.slice(0, 4) ?? null, jerseyConfidence: clamp01(track?.conf ?? null),
        suggestedPlayerId: id.playerId, identity: id.identity, identityReason: id.reason,
        turnoverType: e.type === 'TOV' ? e.turnover_type : null, value, description: e.description.slice(0, 500),
      }).returning();
      recent.push(row!);
      await syncClipForAiEvent(tx, row!.id, video.gameId, video.durationMs, null);
    }
    await tx.update(aiRuns).set({
      doneMs: hi, windowsDone: w.index + 1, framesAnalyzed: sql`${aiRuns.framesAnalyzed} + ${frames.length}`, usage, updatedAt: new Date().toISOString(),
    }).where(eq(aiRuns.id, r.id));
  });
}

const clamp01 = (n: number | null) => (n == null || Number.isNaN(n) ? null : Math.min(1, Math.max(0, n)));
