import { AiProviderError, emptyUsage, type AiProvider, type AgentTool, type Frame, type WindowAnalysis, type WindowContext } from '../src/ai/provider.ts';

/**
 * Test double for the provider interface. It is injected through buildApp's options in tests only;
 * the server itself can only construct the real provider or the "not configured" one.
 */
export class ScriptedProvider implements AiProvider {
  readonly name = 'scripted-test';
  readonly model = 'test-model';
  readonly configured = true;
  windows: { ctx: WindowContext; frames: number[] }[] = [];
  vision: (ctx: WindowContext, frames: Frame[], call: number) => WindowAnalysis = () => ({ players: [], events: [], notes: '' });
  agent: (tools: AgentTool[], userText: string) => Promise<{ text: string; outputs: string[]; used: string[] }> = async () => ({ text: 'ok', outputs: [], used: [] });

  async analyzeWindow(ctx: WindowContext, frames: Frame[]) {
    this.windows.push({ ctx, frames: frames.map((f) => f.videoMs) });
    for (const f of frames) if (f.jpeg[0] !== 0xff || f.jpeg[1] !== 0xd8) throw new Error('frame is not a JPEG');
    return { result: this.vision(ctx, frames, this.windows.length), usage: { ...emptyUsage(), inputTokens: 1000, outputTokens: 100, requests: 1, costUsd: 0.006 } };
  }

  async runAgent({ userText, tools }: { system: string; history: unknown[]; userText: string; tools: AgentTool[] }) {
    const r = await this.agent(tools, userText);
    return { text: r.text, transcript: [{ role: 'user', content: userText }, { role: 'assistant', content: r.text }], toolsUsed: r.used, toolOutputs: r.outputs, usage: { ...emptyUsage(), requests: 1 }, model: this.model };
  }
}

/** Run a tool the way the real provider does (validated input, JSON output). */
export async function callTool(tools: AgentTool[], name: string, input: unknown) {
  const t = tools.find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  return JSON.stringify(await t.run(t.input.parse(input)));
}

export const fail = (msg: string, retryable = false) => { throw new AiProviderError(msg, retryable); };
