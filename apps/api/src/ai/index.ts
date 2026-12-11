import type { AppConfig } from '../app.ts';
import { AnthropicProvider } from './anthropic.ts';
import { UnconfiguredProvider, type AiProvider } from './provider.ts';

export function createAiProvider(config: AppConfig): AiProvider {
  const ai = config.ai;
  if (ai.provider === 'anthropic' && ai.anthropicApiKey) {
    return new AnthropicProvider({
      apiKey: ai.anthropicApiKey, model: ai.model, visionEffort: ai.visionEffort, chatEffort: ai.chatEffort,
      inputPricePerMTok: ai.inputPricePerMTok, outputPricePerMTok: ai.outputPricePerMTok,
    });
  }
  return new UnconfiguredProvider();
}

/** Visual tokens for one frame at this size (images are billed per 28x28 patch). */
export const tokensPerFrame = (w: number, h: number) => Math.ceil(w / 28) * Math.ceil(h / 28);
