import type { AppConfig } from '../app.ts';
import { AnthropicProvider } from './anthropic.ts';
import { GeminiProvider, GEMINI_IMAGE_TOKENS } from './gemini.ts';
import { UnconfiguredProvider, type AiProvider } from './provider.ts';

export function createAiProvider(config: AppConfig): AiProvider {
  const ai = config.ai;
  if (!ai.enabled) return new UnconfiguredProvider();
  const common = { model: ai.model, visionEffort: ai.visionEffort, chatEffort: ai.chatEffort, inputPricePerMTok: ai.inputPricePerMTok, outputPricePerMTok: ai.outputPricePerMTok };
  if (ai.provider === 'gemini' && ai.geminiApiKey) return new GeminiProvider({ ...common, apiKey: ai.geminiApiKey, mediaResolution: ai.geminiMediaResolution });
  if (ai.provider === 'anthropic' && ai.anthropicApiKey) return new AnthropicProvider({ ...common, apiKey: ai.anthropicApiKey });
  return new UnconfiguredProvider();
}

/** Why AI is off, for the status endpoint (null when it is on). Never includes a key. */
export function aiUnavailableReason(config: AppConfig): string | null {
  const ai = config.ai;
  if (!ai.enabled) return 'AI features are switched off in this version (AI_FEATURES is not on).';
  if (ai.provider === 'gemini') return ai.geminiApiKey ? null : 'AI_PROVIDER is gemini but GEMINI_API_KEY is not set on this server.';
  if (ai.provider === 'anthropic') return ai.anthropicApiKey ? null : 'AI_PROVIDER is anthropic but ANTHROPIC_API_KEY is not set on this server.';
  return 'No AI provider is configured on this server (set GEMINI_API_KEY or ANTHROPIC_API_KEY).';
}

/** Claude: images are billed per 28x28 patch. */
export const tokensPerFrame = (w: number, h: number) => Math.ceil(w / 28) * Math.ceil(h / 28);

/** Estimated input tokens for one frame of this size with the configured provider. */
export function frameTokens(config: AppConfig, w: number, h: number) {
  return config.ai.provider === 'gemini' ? GEMINI_IMAGE_TOKENS[config.ai.geminiMediaResolution] : tokensPerFrame(w, h);
}
