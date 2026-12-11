import { describe, it, expect } from 'vitest';
import { planWindows, resolveIdentity, isDuplicate, estimateCost } from '../src/ai/analyze.ts';
import { groundLinks } from '../src/ai/tools.ts';
import { placeInGame } from '../src/routes/ai.ts';
import { pickClips } from '../src/routes/highlights.ts';
import { clipRange } from '../src/ai/clips.ts';
import { config } from '../src/config.ts';
import { AnthropicProvider } from '../src/ai/anthropic.ts';
import { AiProviderError } from '../src/ai/provider.ts';
import { z } from 'zod';

describe('analysis planning', () => {
  it('samples frames and overlaps windows without gaps', () => {
    const w = planWindows(0, 25_000, 1, 10, 2);
    expect(w.map((x) => [x.frameTimes[0], x.frameTimes.at(-1)])).toEqual([[0, 9000], [8000, 17000], [16000, 24000]]);
    const all = new Set(w.flatMap((x) => x.frameTimes));
    expect(all.size).toBe(25);
    expect(planWindows(5000, 7000, 2, 10, 2)[0]!.frameTimes).toEqual([5000, 5500, 6000, 6500]);
  });
  it('estimates cost from frames and prices', () => {
    const cfg = { ...config, ai: { ...config.ai, frameFps: 1, frameWidth: 768, windowFrames: 10, windowOverlap: 2, inputPricePerMTok: 4, outputPricePerMTok: 20 } };
    const e = estimateCost(cfg, 0, 8 * 60_000, 1920, 1080);
    expect(e.frameWidth).toBe(768);
    expect(e.frameHeight).toBe(432);
    expect(e.frames).toBeGreaterThan(480);
    expect(e.costUsd).toBeGreaterThan(0);
    // Twice the footage ≈ twice the cost.
    expect(estimateCost(cfg, 0, 16 * 60_000, 1920, 1080).costUsd / e.costUsd).toBeCloseTo(2, 1);
  });
});

describe('player identification', () => {
  const roster = [{ playerId: 'p23', jerseyNumber: '23' }, { playerId: 'p5', jerseyNumber: '5' }];
  it('identifies only from a confident jersey read matching one roster player', () => {
    expect(resolveIdentity('us', '23', 0.95, roster, 0.8)).toEqual({ playerId: 'p23', identity: 'identified', reason: null });
    expect(resolveIdentity('us', '#23', 0.95, roster, 0.8).playerId).toBe('p23');
    expect(resolveIdentity('us', '23', 0.6, roster, 0.8)).toMatchObject({ playerId: null, identity: 'unidentified', reason: expect.stringMatching(/low confidence/) });
    expect(resolveIdentity('us', null, null, roster, 0.8)).toMatchObject({ playerId: null, reason: 'Jersey number not legible' });
    expect(resolveIdentity('us', '7', 0.99, roster, 0.8)).toMatchObject({ playerId: null, reason: expect.stringMatching(/No single roster player wears #7/) });
    expect(resolveIdentity('unknown', '23', 0.99, roster, 0.8)).toMatchObject({ playerId: null, identity: 'unidentified' });
    expect(resolveIdentity('opp', '23', 0.99, roster, 0.8)).toMatchObject({ playerId: null, identity: 'team' });
    // Two roster players with the same number (e.g. an archived duplicate in the game roster): never guess.
    expect(resolveIdentity('us', '5', 0.99, [...roster, { playerId: 'x', jerseyNumber: '5' }], 0.8).playerId).toBeNull();
  });
  it('treats the same play seen in overlapping windows as one', () => {
    const a = { type: 'FG3_MADE', team: 'us', jerseyNumber: '23', videoMs: 8000 };
    expect(isDuplicate(a, { ...a, videoMs: 10_500 })).toBe(true);
    expect(isDuplicate(a, { ...a, videoMs: 12_000 })).toBe(false);
    expect(isDuplicate(a, { ...a, jerseyNumber: '5' })).toBe(false);
    expect(isDuplicate(a, { ...a, type: 'FG3_MISS' })).toBe(false);
  });
});

describe('placement, clips and reels', () => {
  const settings = { periods: 4, periodMinutes: 8, overtimeMinutes: 4 };
  const periods = [{ period: 1, startMs: 10_000, endMs: 600_000 }, { period: 5, startMs: 700_000, endMs: null }];
  it('places a video moment in a confirmed period with an estimated clock', () => {
    expect(placeInGame(70_000, periods, settings)).toEqual({ period: 1, clockMs: 420_000, clockEstimated: true });
    expect(placeInGame(5_000, periods, settings)).toBeNull();
    expect(placeInGame(650_000, periods, settings)).toBeNull(); // between periods
    expect(placeInGame(760_000, periods, settings)).toEqual({ period: 5, clockMs: 180_000, clockEstimated: true });
  });
  it('adds pre/post context to clips, clamped to the video', () => {
    expect(clipRange(20_000, 60_000)).toEqual({ startMs: 14_000, endMs: 23_000 });
    expect(clipRange(2_000, 4_000)).toEqual({ startMs: 0, endMs: 4_000 });
  });
  it('builds player reels from verified clips of that player only', () => {
    const mk = (id: string, o: object) => ({ clip: { id, verified: true, playerId: 'a', category: 'offense', eventType: 'FG2_MADE', gameId: 'g1', startMs: 0, endMs: 9000, ...o }, videoTitle: '', gameDate: null, opponent: null, seasonId: 's' }) as never;
    const rows = [mk('1', {}), mk('2', { verified: false }), mk('3', { playerId: 'b' }), mk('4', { category: 'defense', eventType: 'STL' }), mk('5', { eventType: 'FG3_MADE', gameId: 'g2' })];
    const ids = (k: Parameters<typeof pickClips>[0], o: Partial<Parameters<typeof pickClips>[2]> = {}) =>
      pickClips(k, rows, { playerId: null, gameId: null, includeUnverified: false, seasonId: 's', ...o }).picked.map((r) => r.clip.id);
    expect(ids('season', { playerId: 'a' })).toEqual(['1', '4', '5']);
    expect(ids('season')).toEqual(['1', '3', '4', '5']);
    expect(ids('season', { includeUnverified: true })).toEqual(['1', '2', '3', '4', '5']);
    expect(ids('defense')).toEqual(['4']);
    expect(ids('complete_game', { gameId: 'g2' })).toEqual(['5']);
    expect(ids('last5', { playerId: 'a' })).toEqual(['1', '4', '5']);
    expect(ids('best', { playerId: 'a' })[0]).toBe('5');
    expect(ids('custom')).toEqual([]);
  });
});

describe('grounded answers', () => {
  it('keeps only links that came from tool results', () => {
    const real = '/hoopiq/videos/11111111-1111-4111-8111-111111111111?t=5000';
    const fake = '/hoopiq/videos/22222222-2222-4222-8222-222222222222?t=9000';
    const r = groundLinks(`See [the steal](${real}) and [a dunk](${fake}) and [web](https://example.com).`, [JSON.stringify([{ link: real }])]);
    expect(r.text).toBe(`See [the steal](${real}) and a dunk and web.`);
    expect(r.citations).toEqual([{ href: real, label: 'the steal' }]);
  });
});

describe('Anthropic provider (HTTP mocked)', () => {
  const ok = (body: object) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', 'request-id': 'req_test' } });
  const message = (content: object[], stop = 'end_turn', usage = { input_tokens: 2000, output_tokens: 300 }) => ({
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, stop_sequence: null, usage,
  });
  const opts = { apiKey: 'sk-test', model: 'claude-opus-5-5', visionEffort: 'medium' as const, chatEffort: 'medium' as const, inputPricePerMTok: 4, outputPricePerMTok: 20 };
  const frames = [{ videoMs: 1000, jpeg: Buffer.from([0xff, 0xd8, 1]) }, { videoMs: 2000, jpeg: Buffer.from([0xff, 0xd8, 2]) }];
  const ctx = { teamName: 'Eagles', opponent: 'Hawks', ourJersey: 'white', oppJersey: 'blue', rosterNumbers: ['23'] };

  it('sends frames with timestamps, structured output and fallbacks; parses the result and cost', async () => {
    let sent: { url: string; headers: Headers; body: Record<string, unknown> } | null = null;
    const result = { players: [], events: [{ type: 'STL', team: 'us', player_label: null, at_ms: 1500, confidence: 0.7, turnover_type: null, description: 'steal' }], notes: '' };
    const p = new AnthropicProvider({ ...opts, fetch: (async (url: string, init: RequestInit) => {
      sent = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(String(init.body)) };
      return ok(message([{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: JSON.stringify(result) }]));
    }) as typeof fetch });
    const r = await p.analyzeWindow(ctx, frames);
    expect(r.result.events[0]!.type).toBe('STL');
    expect(r.usage).toMatchObject({ inputTokens: 2000, outputTokens: 300, requests: 1, costUsd: 0.014 });
    expect(sent!.url).toContain('/v1/messages');
    expect(sent!.headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
    const body = sent!.body as { model: string; fallbacks: string; thinking: object; output_config: { effort: string; format: { type: string; schema: object } }; messages: { content: { type: string; text?: string }[] }[] };
    expect(body.model).toBe('claude-opus-5-5');
    expect(body.fallbacks).toBe('default');
    expect(body.thinking).toEqual({ type: 'adaptive' });
    expect(body.output_config.effort).toBe('medium');
    expect(body.output_config.format.type).toBe('json_schema');
    const content = body.messages[0]!.content;
    expect(content.filter((c) => c.type === 'image')).toHaveLength(2);
    expect(content.filter((c) => c.text?.startsWith('Frame at'))).toHaveLength(2);
    expect(JSON.stringify(body)).not.toMatch(/sk-test/);
  });

  it('reports refusals and auth errors honestly, without retrying hopeless requests', async () => {
    const refusal = new AnthropicProvider({ ...opts, fetch: (async () => ok({ ...message([], 'refusal'), stop_details: { type: 'refusal', category: null, explanation: null } })) as typeof fetch });
    await expect(refusal.analyzeWindow(ctx, frames)).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/declined/) });
    let calls = 0;
    const bad = new AnthropicProvider({ ...opts, fetch: (async () => { calls++; return new Response(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }), { status: 401, headers: { 'content-type': 'application/json' } }); }) as typeof fetch });
    const e = await bad.analyzeWindow(ctx, frames).catch((x) => x);
    expect(e).toBeInstanceOf(AiProviderError);
    expect(e.retryable).toBe(false);
    expect(e.message).toMatch(/ANTHROPIC_API_KEY/);
    expect(calls).toBe(1);
  });

  it('runs the tool loop, validating tool input, and returns the transcript to replay', async () => {
    const bodies: { messages: { role: string; content: unknown }[]; tools: { name: string; input_schema: object }[] }[] = [];
    let n = 0;
    const p = new AnthropicProvider({ ...opts, fetch: (async (_u: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      n++;
      if (n === 1) return ok(message([{ type: 'tool_use', id: 'tu1', name: 'echo', input: { word: 'hi' } }, { type: 'tool_use', id: 'tu2', name: 'echo', input: { word: 5 } }], 'tool_use'));
      return ok(message([{ type: 'text', text: 'Done: hi' }]));
    }) as typeof fetch });
    const tool = { name: 'echo', description: 'echo', input: z.object({ word: z.string() }), run: async (i: unknown) => ({ said: (i as { word: string }).word }) };
    const r = await p.runAgent({ system: 'sys', history: [], userText: 'q', tools: [tool] });
    expect(r.text).toBe('Done: hi');
    expect(r.toolsUsed).toEqual(['echo', 'echo']);
    expect(r.toolOutputs).toEqual(['{"said":"hi"}']);
    expect(bodies[0]!.tools[0]!.input_schema).toMatchObject({ type: 'object', properties: { word: { type: 'string' } } });
    const results = bodies[1]!.messages[2]!.content as { tool_use_id: string; is_error?: boolean }[];
    expect(results.map((x) => [x.tool_use_id, !!x.is_error])).toEqual([['tu1', false], ['tu2', true]]);
    expect(r.transcript).toHaveLength(4);
  });
});
