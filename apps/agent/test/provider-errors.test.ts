import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { OpenAICompatibleProvider, ProviderRequestError } from "../src/ai/openai-compatible";
import { type AIProvider, classifyAiError, type ToolRequest } from "../src/ai/provider";
import { ResilientAIProvider } from "../src/ai/router";
import { AppError } from "../src/api/errors";

const sse = (frames: unknown[]) => new Response(`${frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("")}data: [DONE]\n\n`);
const request: ToolRequest = {
  system: "s",
  messages: [{ role: "user", content: "hi" }],
  maxOutputTokens: 50,
  maxIterations: 3,
  toolBudgetExhausted: () => false,
  tools: [{ name: "t", description: "d", inputSchema: z.object({}), execute: async () => ({ ok: true }) }],
};
async function run() {
  for await (const _event of new OpenAICompatibleProvider("gemini", "m", "k", "https://x").generateWithTools(request)) {
    // drain
  }
}

describe("OpenAI-compatible providers", () => {
  it("returns extra_content and a matching call id with tool results", async () => {
    const bodies: { messages: Record<string, unknown>[] }[] = [];
    const extra = { google: { thought_signature: "sig" } };
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string));
      return bodies.length === 1
        ? sse([{ choices: [{ delta: { tool_calls: [{ extra_content: extra, function: { name: "t", arguments: "{}" } }] } }] }])
        : sse([{ choices: [{ delta: { content: "done" } }] }]);
    });
    await run();
    const [assistant, result] = bodies[1]!.messages.slice(-2) as [{ tool_calls: { id: string; extra_content: unknown }[] }, { tool_call_id: string }];
    expect(assistant.tool_calls[0]!.extra_content).toEqual(extra);
    expect(assistant.tool_calls[0]!.id).toBeTruthy();
    expect(result.tool_call_id).toBe(assistant.tool_calls[0]!.id);
    vi.unstubAllGlobals();
  });

  it("throws on an error frame inside a successful response", async () => {
    vi.stubGlobal("fetch", async () => sse([{ error: { message: "overloaded", code: 503 } }]));
    await expect(run()).rejects.toMatchObject({ status: 503, retryable: true });
    vi.unstubAllGlobals();
  });

  it("does not blame Workers AI for another provider's error", () => {
    expect(classifyAiError(new ProviderRequestError("HTTP 429", 429, "groq")).message).toMatch(/^Groq is rate limiting/);
    expect(classifyAiError(new ProviderRequestError("HTTP 401", 401, "gemini")).message).toMatch(/^Gemini rejected the API key/);
  });

  it("uses the fallback when the Workers AI allocation is exhausted", async () => {
    const make = (id: string, generate: AIProvider["generate"]) => ({ id, model: id, billable: true, generate }) as AIProvider;
    const primary = vi.fn(async (): Promise<never> => {
      throw new AppError("AI_QUOTA_EXHAUSTED", "used up");
    });
    const router = new ResilientAIProvider([make("workers-ai", primary), make("groq", async () => ({ text: "ok" }) as never)], 2, 100);
    expect((await router.generate(request)).text).toBe("ok");
    expect(primary).toHaveBeenCalledTimes(1);
  });
});
