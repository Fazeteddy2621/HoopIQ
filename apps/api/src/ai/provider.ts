import { z } from 'zod';
import type { AiUsage } from '../db/schema.ts';
import { STAT_EVENT_TYPES, TURNOVER_TYPES } from '@hoopiq/shared';

/**
 * Provider abstraction for HoopIQ AI. The rest of the app depends only on this interface, so the
 * provider can be swapped without touching the pipeline. A provider never invents results: when it
 * is not configured every call fails with AiUnavailableError, which the app shows as "unavailable".
 */

/** AI is not configured on this server (no provider / no key). */
export class AiUnavailableError extends Error {}
/** The provider was called and failed. `retryable` = a later attempt may succeed. */
export class AiProviderError extends Error {
  constructor(message: string, public retryable: boolean) { super(message); }
}

export interface Frame { videoMs: number; jpeg: Buffer }

export interface WindowContext {
  teamName: string;
  opponent: string | null;
  ourJersey: string;
  oppJersey: string;
  /** Jersey numbers on our roster. Names are never sent to the provider. */
  rosterNumbers: string[];
}

// What the model may report for one window of frames. Identity is resolved afterwards, in our code.
export const AI_EVENT_TYPES = [...STAT_EVENT_TYPES] as const;
export const windowAnalysisSchema = z.object({
  players: z.array(z.object({
    label: z.string().describe('Short label for this person within these frames, e.g. "A"'),
    team: z.enum(['us', 'opp', 'unknown']),
    jersey_number: z.string().nullable().describe('Only if the digits are actually legible; otherwise null'),
    jersey_confidence: z.number().describe('0-1: how sure the jersey number is read correctly'),
    appearance: z.string().describe('Uniform/visible clothing only; never faces or physical traits'),
    first_ms: z.number().int(),
    last_ms: z.number().int(),
  })),
  events: z.array(z.object({
    type: z.enum(AI_EVENT_TYPES),
    team: z.enum(['us', 'opp', 'unknown']),
    player_label: z.string().nullable().describe('Label from players[] of who did it, or null if unclear'),
    at_ms: z.number().int().describe('Video time of the event, from the frame timestamps'),
    confidence: z.number().describe('0-1: how sure this event happened as described'),
    turnover_type: z.enum(TURNOVER_TYPES).nullable(),
    description: z.string().describe('One short factual sentence of what is visible'),
  })),
  notes: z.string().describe('Anything that limited the analysis (camera angle, occlusion, blur, no game play)'),
});
export type WindowAnalysis = z.infer<typeof windowAnalysisSchema>;

export interface AgentTool {
  name: string;
  description: string;
  input: z.ZodObject;
  run(input: unknown): Promise<unknown>;
}
/**
 * One earlier, successful chat turn. A provider replays `transcript` unchanged only if it wrote it
 * (`provider` is its own name); turns written by another provider are replayed as plain question/answer text.
 */
export interface HistoryTurn { provider: string | null; transcript: unknown[]; question: string; answer: string }
export interface AgentResult {
  text: string;
  /** Provider-specific message params for this turn, to be replayed unchanged next turn. */
  transcript: unknown[];
  toolsUsed: string[];
  /** Raw tool outputs of this turn (used to validate the links the answer cites). */
  toolOutputs: string[];
  usage: AiUsage;
  model: string;
}

export interface AgentRunOptions { system: string; history: HistoryTurn[]; userText: string; tools: AgentTool[]; maxTurns?: number }
export interface AiProvider {
  readonly name: string;
  readonly model: string;
  readonly configured: boolean;
  analyzeWindow(ctx: WindowContext, frames: Frame[]): Promise<{ result: WindowAnalysis; usage: AiUsage }>;
  runAgent(opts: AgentRunOptions): Promise<AgentResult>;
}

export const emptyUsage = (): AiUsage => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, requests: 0, costUsd: 0 });
export function addUsage(a: AiUsage, b: AiUsage): AiUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens, requests: a.requests + b.requests,
    costUsd: Math.round((a.costUsd + b.costUsd) * 10000) / 10000,
  };
}

export class UnconfiguredProvider implements AiProvider {
  readonly name = 'none';
  readonly model = '';
  readonly configured = false;
  private fail(): never {
    throw new AiUnavailableError('HoopIQ AI is not configured on this server. An administrator must set GEMINI_API_KEY or ANTHROPIC_API_KEY (see API_SETUP.md).');
  }
  analyzeWindow(): never { this.fail(); }
  runAgent(): never { this.fail(); }
}
