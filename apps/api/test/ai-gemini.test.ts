import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { GeminiProvider } from '../src/ai/gemini.ts';
import { AnthropicProvider } from '../src/ai/anthropic.ts';
import { AiProviderError } from '../src/ai/provider.ts';

/** Gemini provider against a mocked HTTP layer: request shape, parsing, cost, errors, tool loop, history. */
const ok = (body: object) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const gen = (parts: object[], finishReason = 'STOP', usage = { promptTokenCount: 6000, candidatesTokenCount: 400, thoughtsTokenCount: 600 }) => ({
  candidates: [{ content: { role: 'model', parts }, finishReason }], usageMetadata: usage, modelVersion: 'gemini-test',
});
const opts = { apiKey: 'AIza-test-key', model: 'gemini-test', visionEffort: 'medium' as const, chatEffort: 'low' as const, mediaResolution: 'medium' as const, inputPricePerMTok: 1.5, outputPricePerMTok: 7.5 };
const frames = [{ videoMs: 1000, jpeg: Buffer.from([0xff, 0xd8, 1]) }, { videoMs: 2000, jpeg: Buffer.from([0xff, 0xd8, 2]) }];
const ctx = { teamName: 'Eagles', opponent: 'Hawks', ourJersey: 'white', oppJersey: 'blue', rosterNumbers: ['23'] };
type Sent = { url: string; headers: Headers; body: Record<string, any> };
const capture = (sent: Sent[], reply: (n: number) => Response) => (async (url: string | URL | Request, init?: RequestInit) => {
  sent.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
  return reply(sent.length);
}) as typeof fetch;

describe('Gemini provider (HTTP mocked)', () => {
  it('sends labelled frames with a JSON schema, thinking and media resolution; key only in the header', async () => {
    const sent: Sent[] = [];
    const result = { players: [{ label: 'A', team: 'us', jersey_number: '23', jersey_confidence: 0.9, appearance: 'white #23', first_ms: 1000, last_ms: 2000 }],
      events: [{ type: 'FG3_MADE', team: 'us', player_label: 'A', at_ms: 1500, confidence: 0.85, turnover_type: null, description: 'three' }], notes: '' };
    const p = new GeminiProvider({ ...opts, fetch: capture(sent, () => ok(gen([{ text: JSON.stringify(result) }]))) });
    const r = await p.analyzeWindow(ctx, frames);
    expect(r.result.events[0]!.type).toBe('FG3_MADE');
    // 6000 in × $1.5 + (400 + 600 thinking) out × $7.5, per million
    expect(r.usage).toMatchObject({ inputTokens: 6000, outputTokens: 1000, requests: 1, costUsd: 0.0165 });
    const s = sent[0]!;
    expect(s.url).toContain('models/gemini-test:generateContent');
    expect(s.headers.get('x-goog-api-key')).toBe('AIza-test-key');
    expect(s.url + JSON.stringify(s.body)).not.toContain('AIza-test-key');
    const parts = s.body.contents[0].parts as { text?: string; inlineData?: { mimeType: string } }[];
    expect(parts.filter((x) => x.inlineData?.mimeType === 'image/jpeg')).toHaveLength(2);
    expect(parts.filter((x) => x.text?.startsWith('Frame at'))).toHaveLength(2);
    const cfg = s.body.generationConfig;
    expect(cfg.responseMimeType).toBe('application/json');
    expect(cfg.responseJsonSchema).toMatchObject({ type: 'object', properties: { events: { type: 'array' } } });
    expect(cfg.responseJsonSchema.$schema).toBeUndefined();
    expect(cfg.thinkingConfig).toEqual({ thinkingLevel: 'MEDIUM' });
    expect(cfg.mediaResolution).toBe('MEDIA_RESOLUTION_MEDIUM');
    expect(JSON.stringify(s.body.systemInstruction)).toMatch(/never use faces/i);
  });

  it('rejects malformed output and reports safety blocks and bad keys honestly', async () => {
    const bad = new GeminiProvider({ ...opts, fetch: capture([], () => ok(gen([{ text: '{"players": "nope"}' }]))) });
    await expect(bad.analyzeWindow(ctx, frames)).rejects.toMatchObject({ retryable: true, message: expect.stringMatching(/expected format/) });
    const blocked = new GeminiProvider({ ...opts, fetch: capture([], () => ok(gen([], 'SAFETY'))) });
    await expect(blocked.analyzeWindow(ctx, frames)).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/declined.*SAFETY/) });
    const sent: Sent[] = [];
    const key = new GeminiProvider({ ...opts, fetch: capture(sent, () => new Response(JSON.stringify({ error: { code: 403, message: 'Permission denied', status: 'PERMISSION_DENIED' } }), { status: 403, headers: { 'content-type': 'application/json' } })) });
    const e = await key.analyzeWindow(ctx, frames).catch((x) => x);
    expect(e).toBeInstanceOf(AiProviderError);
    expect(e.retryable).toBe(false);
    expect(e.message).toMatch(/GEMINI_API_KEY/);
    expect(sent).toHaveLength(1); // not retried
  });

  it('runs the tool loop, validates inputs, keeps thought signatures, and replays history per provider', async () => {
    const sent: Sent[] = [];
    const p = new GeminiProvider({ ...opts, fetch: capture(sent, (n) => (n === 1
      ? ok(gen([{ functionCall: { id: 'c1', name: 'echo', args: { word: 'hi' } }, thoughtSignature: 'sig-1' }, { functionCall: { id: 'c2', name: 'echo', args: { word: 5 } } }]))
      : ok(gen([{ text: 'thinking…', thought: true }, { text: 'Done: hi' }])))) });
    const tool = { name: 'echo', description: 'echo', input: z.object({ word: z.string() }), run: async (i: unknown) => ({ said: (i as { word: string }).word }) };
    const history = [
      { provider: 'anthropic', transcript: [{ role: 'user', content: 'raw claude turn' }], question: 'Earlier Q', answer: 'Earlier A' },
      { provider: 'gemini', transcript: [{ role: 'user', parts: [{ text: 'G Q' }] }, { role: 'model', parts: [{ text: 'G A', thoughtSignature: 'old' }] }], question: 'G Q', answer: 'G A' },
    ];
    const r = await p.runAgent({ system: 'sys', history, userText: 'q', tools: [tool] });
    expect(r.text).toBe('Done: hi');
    expect(r.toolsUsed).toEqual(['echo', 'echo']);
    expect(r.toolOutputs).toEqual(['{"said":"hi"}']);
    expect(r.model).toBe('gemini-test');
    expect(r.transcript).toHaveLength(4);
    const first = sent[0]!.body;
    expect(first.tools[0].functionDeclarations[0]).toMatchObject({ name: 'echo', parametersJsonSchema: { type: 'object', properties: { word: { type: 'string' } } } });
    expect(first.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
    // Claude's raw turn became plain text; Gemini's own turn was replayed as-is.
    expect(first.contents.slice(0, 4)).toEqual([
      { role: 'user', parts: [{ text: 'Earlier Q' }] }, { role: 'model', parts: [{ text: 'Earlier A' }] },
      { role: 'user', parts: [{ text: 'G Q' }] }, { role: 'model', parts: [{ text: 'G A', thoughtSignature: 'old' }] },
    ]);
    const second = sent[1]!.body.contents as { role: string; parts: any[] }[];
    expect(second.at(-2)!.parts[0].thoughtSignature).toBe('sig-1');
    const responses = second.at(-1)!.parts.map((x) => x.functionResponse);
    expect(responses.map((x) => [x.id, 'error' in x.response])).toEqual([['c1', false], ['c2', true]]);
  });

  it('Claude replays a Gemini turn as text, never its raw transcript', async () => {
    let body: { messages: unknown[] } | null = null;
    const p = new AnthropicProvider({ apiKey: 'sk', model: 'm', visionEffort: 'medium', chatEffort: 'medium', inputPricePerMTok: 4, outputPricePerMTok: 20,
      fetch: (async (_u: string, init: RequestInit) => {
        body = JSON.parse(String(init.body));
        return ok({ id: 'x', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });
      }) as typeof fetch });
    await p.runAgent({ system: 's', history: [{ provider: 'gemini', transcript: [{ role: 'model', parts: [] }], question: 'Q', answer: 'A' }], userText: 'q', tools: [] });
    expect(body!.messages.slice(0, 2)).toEqual([{ role: 'user', content: 'Q' }, { role: 'assistant', content: 'A' }]);
  });
});

describe('provider selection and estimates', async () => {
  const { config } = await import('../src/config.ts');
  const { createAiProvider, aiUnavailableReason } = await import('../src/ai/index.ts');
  const { estimateCost } = await import('../src/ai/analyze.ts');
  const withAi = (ai: Partial<typeof config.ai>) => ({ ...config, ai: { ...config.ai, enabled: true, ...ai } });

  it('picks the configured provider and explains a missing key', () => {
    const g = withAi({ provider: 'gemini', geminiApiKey: 'k', model: 'gemini-x' });
    expect(createAiProvider(g)).toMatchObject({ name: 'gemini', model: 'gemini-x', configured: true });
    expect(aiUnavailableReason(g)).toBeNull();
    const missing = withAi({ provider: 'gemini', geminiApiKey: undefined });
    expect(createAiProvider(missing).configured).toBe(false);
    expect(aiUnavailableReason(missing)).toMatch(/GEMINI_API_KEY/);
    expect(createAiProvider(withAi({ provider: 'anthropic', anthropicApiKey: 'k' })).name).toBe('anthropic');
    expect(aiUnavailableReason(withAi({ provider: 'none' }))).toMatch(/GEMINI_API_KEY or ANTHROPIC_API_KEY/);
    // On hold: with AI_FEATURES off, no provider is used even when a key is set.
    const off = withAi({ enabled: false, provider: 'gemini', geminiApiKey: 'k' });
    expect(createAiProvider(off).configured).toBe(false);
    expect(aiUnavailableReason(off)).toMatch(/switched off/);
  });

  it('estimates Gemini cost from its per-image token count', () => {
    const g = withAi({ provider: 'gemini', geminiMediaResolution: 'medium', inputPricePerMTok: 1.5, outputPricePerMTok: 7.5 });
    const hour = estimateCost(g, 0, 3_600_000, 1920, 1080);
    expect(hour.frames).toBe(4498);
    expect(hour.inputTokens).toBe(4498 * (560 + 12) + hour.windows * 1400);
    expect(hour.costUsd).toBeCloseTo(hour.inputTokens * 1.5 / 1e6 + hour.outputTokens * 7.5 / 1e6, 1);
    const low = estimateCost(withAi({ provider: 'gemini', geminiMediaResolution: 'low' }), 0, 3_600_000, 1920, 1080);
    expect(low.inputTokens).toBeLessThan(hour.inputTokens);
  });
});
