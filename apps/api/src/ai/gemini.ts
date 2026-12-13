import {
  GoogleGenAI, ApiError, FinishReason, MediaResolution, ThinkingLevel,
  type Content, type FunctionCall, type GenerateContentResponse, type Part,
} from '@google/genai';
import { z } from 'zod';
import type { AiUsage } from '../db/schema.ts';
import {
  AiProviderError, windowAnalysisSchema, emptyUsage, addUsage,
  type AiProvider, type AgentResult, type AgentRunOptions, type Frame, type WindowContext,
} from './provider.ts';
import { VISION_SYSTEM, windowPrompt } from './anthropic.ts';

type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export interface GeminiOptions {
  apiKey: string;
  model: string;
  visionEffort: Effort;
  chatEffort: Effort;
  mediaResolution: 'low' | 'medium' | 'high';
  inputPricePerMTok: number;
  outputPricePerMTok: number;
  /** Tests only: a fetch to intercept HTTP. */
  fetch?: typeof fetch;
}

const THINKING: Record<Effort, ThinkingLevel> = {
  low: ThinkingLevel.LOW, medium: ThinkingLevel.MEDIUM, high: ThinkingLevel.HIGH, xhigh: ThinkingLevel.HIGH, max: ThinkingLevel.HIGH,
};
const RESOLUTION = { low: MediaResolution.MEDIA_RESOLUTION_LOW, medium: MediaResolution.MEDIA_RESOLUTION_MEDIUM, high: MediaResolution.MEDIA_RESOLUTION_HIGH };
/** Approximate tokens per image for Gemini 3 models at each media resolution (Gemini API docs). */
export const GEMINI_IMAGE_TOKENS = { low: 280, medium: 560, high: 1120 } as const;

const SAFETY_BLOCKS = new Set<string>([
  FinishReason.SAFETY, FinishReason.PROHIBITED_CONTENT, FinishReason.BLOCKLIST, FinishReason.SPII,
  FinishReason.IMAGE_SAFETY, FinishReason.IMAGE_PROHIBITED_CONTENT, FinishReason.RECITATION,
]);

/** JSON Schema for Gemini's structured output / function parameters (drops keywords it does not accept). */
function jsonSchema(schema: z.ZodType) {
  const s = z.toJSONSchema(schema, { target: 'draft-2020-12' }) as Record<string, unknown>;
  delete s.$schema;
  return s;
}

/** Google Gemini (AI Studio / Gemini Developer API). The key is sent only from this server. */
export class GeminiProvider implements AiProvider {
  readonly name = 'gemini';
  readonly configured = true;
  readonly model: string;
  private client: GoogleGenAI;

  constructor(private opts: GeminiOptions) {
    this.model = opts.model;
    this.client = new GoogleGenAI({
      apiKey: opts.apiKey,
      // The SDK retries 408/429/5xx with exponential backoff.
      httpOptions: { timeout: 10 * 60_000, retryOptions: { attempts: 3 }, ...(opts.fetch ? { fetch: opts.fetch } : {}) },
    });
  }

  private usage(res: GenerateContentResponse): AiUsage {
    const u = res.usageMetadata;
    if (!u) return { ...emptyUsage(), requests: 1 };
    const cached = u.cachedContentTokenCount ?? 0;
    const input = (u.promptTokenCount ?? 0) + (u.toolUsePromptTokenCount ?? 0);
    // Output is billed including thinking tokens.
    const output = (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0);
    const cost = ((input - cached) + cached * 0.1) * this.opts.inputPricePerMTok / 1e6 + output * this.opts.outputPricePerMTok / 1e6;
    return { inputTokens: input, outputTokens: output, cacheReadTokens: cached, requests: 1, costUsd: Math.round(cost * 10000) / 10000 };
  }

  /** Blocked prompts and safety stops become a clear, non-retryable error instead of an empty answer. */
  private checkBlocked(res: GenerateContentResponse, what: string) {
    if (res.promptFeedback?.blockReason) throw new AiProviderError(`The AI service declined to ${what} (${res.promptFeedback.blockReason}).`, false);
    const reason = res.candidates?.[0]?.finishReason;
    if (reason && SAFETY_BLOCKS.has(reason)) throw new AiProviderError(`The AI service declined to ${what} (${reason}).`, false);
    if (reason === FinishReason.MAX_TOKENS) throw new AiProviderError('The AI response was cut off before it finished.', true);
  }

  private wrap(e: unknown): never {
    if (e instanceof AiProviderError) throw e;
    if (e instanceof ApiError) {
      if (e.status === 400 && /api key/i.test(e.message)) throw new AiProviderError('The AI service rejected the server\'s API key. Check GEMINI_API_KEY.', false);
      if (e.status === 401 || e.status === 403) throw new AiProviderError('The AI service rejected the server\'s API key or it lacks access. Check GEMINI_API_KEY.', false);
      if (e.status === 404) throw new AiProviderError(`The AI model "${this.model}" was not found. Check AI_MODEL.`, false);
      if (e.status === 429) throw new AiProviderError('The AI service is rate-limiting requests (or the free-tier quota is used up). It will be retried.', true);
      if (e.status >= 500) throw new AiProviderError(`AI service error (${e.status}). It will be retried.`, true);
      throw new AiProviderError(`The AI service rejected the request: ${e.message}`, false);
    }
    if (e instanceof TypeError || (e as { name?: string }).name === 'AbortError') throw new AiProviderError('Could not reach the AI service. It will be retried.', true);
    throw e;
  }

  async analyzeWindow(ctx: WindowContext, frames: Frame[]) {
    const parts: Part[] = [{ text: windowPrompt(ctx, frames) }];
    for (const f of frames) {
      parts.push({ text: `Frame at ${f.videoMs} ms:` });
      parts.push({ inlineData: { mimeType: 'image/jpeg', data: f.jpeg.toString('base64') } });
    }
    try {
      const res = await this.client.models.generateContent({
        model: this.model,
        contents: [{ role: 'user', parts }],
        config: {
          systemInstruction: VISION_SYSTEM,
          responseMimeType: 'application/json',
          responseJsonSchema: jsonSchema(windowAnalysisSchema),
          mediaResolution: RESOLUTION[this.opts.mediaResolution],
          thinkingConfig: { thinkingLevel: THINKING[this.opts.visionEffort] },
          maxOutputTokens: 16000,
        },
      });
      const usage = this.usage(res);
      this.checkBlocked(res, 'analyse this part of the video');
      let json: unknown;
      try { json = JSON.parse(res.text ?? ''); } catch { throw new AiProviderError('The AI response was not valid JSON.', true); }
      const parsed = windowAnalysisSchema.safeParse(json);
      if (!parsed.success) throw new AiProviderError('The AI response did not match the expected format.', true);
      return { result: parsed.data, usage };
    } catch (e) { this.wrap(e); }
  }

  async runAgent({ system, history, userText, tools, maxTurns = 8 }: AgentRunOptions): Promise<AgentResult> {
    const declarations = tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: jsonSchema(t.input) }));
    // Our own earlier turns replay exactly as returned (they carry Gemini's thought signatures); others as plain text.
    const prior: Content[] = history.flatMap((h) => (h.provider === this.name
      ? h.transcript as Content[]
      : [{ role: 'user', parts: [{ text: h.question }] }, { role: 'model', parts: [{ text: h.answer }] }]));
    const turn: Content[] = [{ role: 'user', parts: [{ text: userText }] }];
    const toolsUsed: string[] = [];
    const toolOutputs: string[] = [];
    let usage = emptyUsage();
    try {
      for (let i = 0; i < maxTurns; i++) {
        const res = await this.client.models.generateContent({
          model: this.model,
          contents: [...prior, ...turn],
          config: {
            systemInstruction: system,
            tools: [{ functionDeclarations: declarations }],
            thinkingConfig: { thinkingLevel: THINKING[this.opts.chatEffort] },
            maxOutputTokens: 16000,
          },
        });
        usage = addUsage(usage, this.usage(res));
        this.checkBlocked(res, 'answer this question');
        const content = res.candidates?.[0]?.content;
        if (!content?.parts?.length) throw new AiProviderError('The AI returned an empty answer.', true);
        // Keep the model's content unchanged: function calls carry thought signatures that must be sent back.
        turn.push({ role: 'model', parts: content.parts });
        const calls: FunctionCall[] = res.functionCalls ?? [];
        if (calls.length === 0) {
          const text = content.parts.filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim();
          return { text, transcript: turn, toolsUsed, toolOutputs, usage, model: res.modelVersion ?? this.model };
        }
        const responses: Part[] = [];
        for (const call of calls) {
          const name = call.name ?? '';
          const tool = tools.find((t) => t.name === name);
          toolsUsed.push(name);
          const reply = (response: Record<string, unknown>) => responses.push({ functionResponse: { id: call.id, name, response } });
          if (!tool) { reply({ error: `Unknown tool ${name}` }); continue; }
          const parsed = tool.input.safeParse(call.args ?? {});
          if (!parsed.success) { reply({ error: `Invalid input: ${parsed.error.issues[0]?.message}` }); continue; }
          try {
            const out = JSON.stringify(await tool.run(parsed.data));
            toolOutputs.push(out);
            reply({ output: out });
          } catch (e) {
            reply({ error: `Tool failed: ${(e as Error).message}` });
          }
        }
        turn.push({ role: 'user', parts: responses });
      }
      throw new AiProviderError('The AI needed too many steps to answer. Try a narrower question.', false);
    } catch (e) { this.wrap(e); }
  }
}
