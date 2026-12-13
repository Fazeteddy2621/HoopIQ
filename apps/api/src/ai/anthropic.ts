import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import type { AiUsage } from '../db/schema.ts';
import {
  AiProviderError, windowAnalysisSchema, emptyUsage, addUsage,
  type AiProvider, type AgentResult, type AgentRunOptions, type Frame, type WindowContext,
} from './provider.ts';

type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export interface AnthropicOptions {
  apiKey: string;
  model: string;
  visionEffort: Effort;
  chatEffort: Effort;
  inputPricePerMTok: number;
  outputPricePerMTok: number;
  /** Tests only: a fetch to intercept HTTP. */
  fetch?: typeof fetch;
}

// Server-side fallback on a safety-classifier refusal: the API re-runs the request on its recommended model.
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export const VISION_SYSTEM = `You analyse frames from a single amateur basketball game recording for a coach. You suggest events for the coach to review; you are never the official record.

Rules:
- Report only what is visible in these frames. If the frames show no live play (warm-ups, timeouts, breaks, crowd), report no events.
- Identify people ONLY by uniform: team (from jersey colour) and jersey number. Never use faces, never describe faces or physical/biometric traits, never guess a name.
- Report a jersey number only when its digits are legible in at least one frame; otherwise jersey_number = null. Do not infer a number from position on court, and never attribute an event to a player because they are nearest the ball.
- If you cannot tell who did something, set player_label = null. If you cannot tell the team, use "unknown".
- Each frame is labelled with its video time in milliseconds. Use those times for at_ms, first_ms and last_ms.
- Calibrate confidence honestly: 0.9+ only when the action and its outcome are clearly visible. A shot whose result you cannot see is not a make or a miss: omit it or keep confidence low.
- Two-point vs three-point: use the visible three-point line; if unsure, lower the confidence.
- Event types: FG2_MADE, FG2_MISS, FG3_MADE, FG3_MISS, FT_MADE, FT_MISS, OREB, DREB, AST, STL, BLK, TOV (set turnover_type), PF (personal foul).
- Frames are about a second apart, so fast actions may fall between frames. Say what limited you in notes.`;

export function windowPrompt(ctx: WindowContext, frames: Frame[]) {
  return `Team "us": ${ctx.teamName}, wearing ${ctx.ourJersey}. Jersey numbers on our roster: ${ctx.rosterNumbers.join(', ') || 'unknown'}.
Opponent ("opp")${ctx.opponent ? `: ${ctx.opponent}` : ''}, wearing ${ctx.oppJersey}.
${frames.length} frames follow, from ${frames[0]!.videoMs} ms to ${frames.at(-1)!.videoMs} ms of the video.`;
}

export class AnthropicProvider implements AiProvider {
  readonly name = 'anthropic';
  readonly configured = true;
  readonly model: string;
  private client: Anthropic;

  constructor(private opts: AnthropicOptions) {
    this.model = opts.model;
    // The SDK retries 429/5xx/connection errors itself (2 retries with backoff).
    this.client = new Anthropic({ apiKey: opts.apiKey, fetch: opts.fetch, maxRetries: 2, timeout: 10 * 60_000 });
  }

  private usage(u: Anthropic.Beta.BetaUsage | undefined): AiUsage {
    if (!u) return emptyUsage();
    const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    const cost = ((u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) * 1.25 + (u.cache_read_input_tokens ?? 0) * 0.1) * this.opts.inputPricePerMTok / 1e6
      + (u.output_tokens ?? 0) * this.opts.outputPricePerMTok / 1e6;
    return { inputTokens: input, outputTokens: u.output_tokens ?? 0, cacheReadTokens: u.cache_read_input_tokens ?? 0, requests: 1, costUsd: Math.round(cost * 10000) / 10000 };
  }

  /** Convert SDK errors into AiProviderError with an honest, user-facing message. */
  private wrap(e: unknown): never {
    if (e instanceof AiProviderError) throw e;
    if (e instanceof Anthropic.AuthenticationError) throw new AiProviderError('The AI service rejected the server\'s API key. Check ANTHROPIC_API_KEY.', false);
    if (e instanceof Anthropic.PermissionDeniedError) throw new AiProviderError('The API key does not have access to this model.', false);
    if (e instanceof Anthropic.NotFoundError) throw new AiProviderError(`The AI model "${this.model}" was not found. Check AI_MODEL.`, false);
    if (e instanceof Anthropic.BadRequestError) throw new AiProviderError(`The AI service rejected the request: ${e.message}`, false);
    if (e instanceof Anthropic.RateLimitError) throw new AiProviderError('The AI service is rate-limiting requests. It will be retried.', true);
    if (e instanceof Anthropic.APIConnectionError) throw new AiProviderError('Could not reach the AI service. It will be retried.', true);
    if (e instanceof Anthropic.APIError) throw new AiProviderError(`AI service error (${e.status ?? 'unknown'}). It will be retried.`, true);
    throw e;
  }

  async analyzeWindow(ctx: WindowContext, frames: Frame[]) {
    const content: Anthropic.Beta.BetaContentBlockParam[] = [{ type: 'text', text: windowPrompt(ctx, frames) }];
    for (const f of frames) {
      content.push({ type: 'text', text: `Frame at ${f.videoMs} ms:` });
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: f.jpeg.toString('base64') } });
    }
    try {
      const res = await this.client.beta.messages.parse({
        model: this.model,
        max_tokens: 16000,
        betas: [FALLBACK_BETA],
        fallbacks: 'default',
        thinking: { type: 'adaptive' },
        output_config: { effort: this.opts.visionEffort, format: betaZodOutputFormat(windowAnalysisSchema) },
        system: VISION_SYSTEM,
        messages: [{ role: 'user', content }],
      });
      const usage = this.usageAll(res);
      if (res.stop_reason === 'refusal') throw new AiProviderError('The AI service declined to analyse this part of the video.', false);
      if (res.stop_reason === 'max_tokens') throw new AiProviderError('The AI response was cut off before it finished.', true);
      if (!res.parsed_output) throw new AiProviderError('The AI response did not match the expected format.', true);
      return { result: res.parsed_output, usage };
    } catch (e) { this.wrap(e); }
  }

  /** Sum per-attempt usage when a fallback ran (top-level usage covers only the final attempt). */
  private usageAll(res: { usage: Anthropic.Beta.BetaUsage }): AiUsage {
    const iters = (res.usage as { iterations?: Anthropic.Beta.BetaUsage[] | null }).iterations;
    if (iters && iters.length > 1) return iters.reduce((a, u) => addUsage(a, this.usage(u)), emptyUsage());
    return this.usage(res.usage);
  }

  async runAgent({ system, history, userText, tools, maxTurns = 8 }: AgentRunOptions): Promise<AgentResult> {
    const defs: Anthropic.Beta.BetaTool[] = tools.map((t, i) => ({
      name: t.name,
      description: t.description,
      input_schema: z.toJSONSchema(t.input, { target: 'draft-7' }) as Anthropic.Beta.BetaTool.InputSchema,
      // Cache the stable prefix (tools + system) across turns and conversations.
      ...(i === tools.length - 1 ? { cache_control: { type: 'ephemeral' as const } } : {}),
    }));
    // Our own earlier turns replay exactly as the API returned them; another provider's turns as plain text.
    const prior: Anthropic.Beta.BetaMessageParam[] = history.flatMap((h) => (h.provider === this.name
      ? h.transcript as Anthropic.Beta.BetaMessageParam[]
      : [{ role: 'user' as const, content: h.question }, { role: 'assistant' as const, content: h.answer }]));
    const turn: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: userText }];
    const toolsUsed: string[] = [];
    const toolOutputs: string[] = [];
    let usage = emptyUsage();
    let model = this.model;
    try {
      for (let i = 0; i < maxTurns; i++) {
        const res = await this.client.beta.messages.create({
          model: this.model,
          max_tokens: 16000,
          betas: [FALLBACK_BETA],
          fallbacks: 'default',
          thinking: { type: 'adaptive' },
          output_config: { effort: this.opts.chatEffort },
          system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
          tools: defs,
          messages: [...prior, ...turn],
        });
        usage = addUsage(usage, this.usageAll(res));
        model = res.model;
        if (res.stop_reason === 'refusal') throw new AiProviderError('The AI service declined to answer this question.', false);
        turn.push({ role: 'assistant', content: res.content as Anthropic.Beta.BetaContentBlockParam[] });
        if (res.stop_reason === 'pause_turn') continue;
        const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
        if (res.stop_reason !== 'tool_use' || calls.length === 0) {
          if (res.stop_reason === 'max_tokens') throw new AiProviderError('The answer was cut off before it finished.', true);
          const text = res.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('\n').trim();
          return { text, transcript: turn, toolsUsed, toolOutputs, usage, model };
        }
        const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
        for (const call of calls) {
          const tool = tools.find((t) => t.name === call.name);
          toolsUsed.push(call.name);
          if (!tool) { results.push({ type: 'tool_result', tool_use_id: call.id, content: `Unknown tool ${call.name}`, is_error: true }); continue; }
          const parsed = tool.input.safeParse(call.input);
          if (!parsed.success) {
            results.push({ type: 'tool_result', tool_use_id: call.id, content: `Invalid input: ${parsed.error.issues[0]?.message}`, is_error: true });
            continue;
          }
          try {
            const out = JSON.stringify(await tool.run(parsed.data));
            toolOutputs.push(out);
            results.push({ type: 'tool_result', tool_use_id: call.id, content: out });
          } catch (e) {
            results.push({ type: 'tool_result', tool_use_id: call.id, content: `Tool failed: ${(e as Error).message}`, is_error: true });
          }
        }
        turn.push({ role: 'user', content: results });
      }
      throw new AiProviderError('The AI needed too many steps to answer. Try a narrower question.', false);
    } catch (e) { this.wrap(e); }
  }
}
