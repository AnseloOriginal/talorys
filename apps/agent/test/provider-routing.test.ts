import { describe, expect, it, vi } from "vitest";
import { BaseProvider, type StepEvent, type StepRequest } from "../src/ai/base";
import type { ToolRequest, Usage } from "../src/ai/provider";
import { ProviderRequestError } from "../src/ai/openai-compatible";
import { AIProviderCredentials } from "../src/ai/credentials";
import { ResilientAIProvider } from "../src/ai/router";
import { chatCapabilityForMessage } from "../src/api/routes/chat";
import { inAgent } from "./helpers";

const usage: Usage = {
  model: "test-model",
  billable: true,
  inputTokens: { reported: 1, estimated: 0 },
  outputTokens: { reported: 1, estimated: 0 },
  cachedInputTokens: 0,
};

type Step = () => AsyncIterable<StepEvent>;

const answer = (text: string, used: Usage = usage): Step => async function* () {
  yield { type: "usage", usage: used };
  yield { type: "text", delta: text };
  yield { type: "finish", reason: "stop", origin: "fake" };
};

class FakeProvider extends BaseProvider {
  readonly billable = true;
  readonly model: string;
  constructor(readonly id: string, private readonly run: Step) {
    super();
    this.model = `${id}-model`;
  }
  step(_req: StepRequest): AsyncIterable<StepEvent> {
    return this.run();
  }
}

const provider = (id: string, run: Step) => new FakeProvider(id, run);
// biome-ignore lint/correctness/useYield: a call that fails before producing anything
const failing = (error: Error): Step => async function* () {
  throw error;
};

describe("AI provider routing and retries", () => {
  it("routes planning requests to the project-planning capability", () => {
    expect(chatCapabilityForMessage("Please plan my week")).toBe("project_planning");
    expect(chatCapabilityForMessage("Break down this project into milestones")).toBe("project_planning");
    expect(chatCapabilityForMessage("What is the weather today?")).toBe("chat");
  });

  it("retries a transient failure even when no fallback provider is configured", async () => {
    let attempts = 0;
    const primary = provider("groq", async function* () {
      attempts++;
      if (attempts === 1) throw new ProviderRequestError("Groq is busy", 429, "groq");
      yield* answer("ready")();
    });
    const router = new ResilientAIProvider([primary], 1, 100);
    const result = await router.generate({
      system: "test",
      messages: [{ role: "user", content: "hello" }],
      maxOutputTokens: 30,
    });
    expect(result.text).toBe("ready");
    expect(attempts).toBe(2);
  });

  it("switches to the configured fallback after transient failures are exhausted", async () => {
    const onFallback = vi.fn();
    const primary = provider("gemini", failing(new ProviderRequestError("Gemini rate limit", 429, "gemini")));
    const fallback = provider("workers-ai", answer("fallback", { ...usage, model: "@cf/test" }));
    const router = new ResilientAIProvider([primary, fallback], 0, 100, onFallback);
    const result = await router.generate({
      system: "test",
      messages: [{ role: "user", content: "hello" }],
      maxOutputTokens: 30,
    });
    expect(result.text).toBe("fallback");
    expect(onFallback).toHaveBeenCalledWith("gemini", "workers-ai", expect.stringContaining("rate limit"));
  });

  it("does not switch providers after a streaming response has started", async () => {
    const fallback = provider("gemini", answer("must not run"));
    const fallbackRun = vi.spyOn(fallback, "step");
    const primary = provider("groq", async function* () {
      yield { type: "text", delta: "partial" };
      throw new ProviderRequestError("connection dropped", 503, "groq");
    });
    const router = new ResilientAIProvider([primary, fallback], 2, 100);
    const req: ToolRequest = {
      system: "test",
      messages: [{ role: "user", content: "hello" }],
      maxOutputTokens: 30,
      tools: [],
      maxIterations: 1,
      toolBudgetExhausted: () => true,
    };
    const received: string[] = [];
    await expect(async () => {
      for await (const event of router.generateWithTools(req)) {
        if (event.type === "text") received.push(event.delta);
      }
    }).rejects.toThrow("connection dropped");
    expect(received).toEqual(["partial"]);
    expect(fallbackRun).not.toHaveBeenCalled();
  });

  it("encrypts Groq and Gemini API credentials and never returns them in status", async () => {
    await inAgent(async (agent) => {
      const service = new AIProviderCredentials(agent.services.db, "test-encryption-secret-0123456789abcdef0123456789abcdef");
      const secret = "gsk_test_secret_that_must_not_be_returned_123";
      expect(service.available).toBe(true);
      await service.set("groq", secret);
      expect(await service.get("groq")).toBe(secret);
      const status = service.status();
      expect(status.groq.configured).toBe(true);
      expect(JSON.stringify(status)).not.toContain(secret);
      service.delete("groq");
      expect(await service.get("groq")).toBeNull();
      expect(service.status().groq.configured).toBe(false);
    });
  });
});
