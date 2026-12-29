import { AI_PROVIDERS, EXTERNAL_AI_PROVIDER_IDS } from "@talorys/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { AnthropicProvider } from "../src/ai/anthropic";
import { BaseProvider, type StepEvent, type StepRequest } from "../src/ai/base";
import { AIProviderCredentials } from "../src/ai/credentials";
import { OpenAICompatibleProvider } from "../src/ai/openai-compatible";
import { type AgentEvent, ProviderRequestError, type ToolRequest } from "../src/ai/provider";
import { ResilientAIProvider, type RouterOptions } from "../src/ai/router";
import { CloudflareWorkersAIProvider } from "../src/ai/workers-ai";
import { MIGRATIONS, migrate } from "../src/db/migrations";
import { inAgent } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const base = { system: "s", messages: [{ role: "user" as const, content: "hi" }], maxOutputTokens: 100, temperature: 0.3 };
const toolRequest = (execute = vi.fn(async () => ({ ok: true }))): ToolRequest => ({
  ...base,
  maxIterations: 4,
  toolBudgetExhausted: () => false,
  tools: [{ name: "t", description: "d", inputSchema: z.object({ q: z.string().default("x") }), execute }],
});

const sse = (frames: unknown[], done = true) =>
  new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("") + (done ? "data: [DONE]\n\n" : ""));
const httpError = (status: number, headers?: Record<string, string>) => new Response(JSON.stringify({ error: { message: "nope" } }), { status, headers });
const openaiText = (content: string, finish = "stop") => sse([{ choices: [{ delta: { content }, finish_reason: finish }] }]);
const openaiTool = () => sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "call.1", function: { name: "t", arguments: "{}" } }] }, finish_reason: "tool_calls" }] }]);

const groq = () => new OpenAICompatibleProvider("groq", "m", "k", "https://groq.test");
const claude = () => new AnthropicProvider("anthropic", "claude-test", "k", "https://claude.test", 2048);

/** Answers each request in order and records what was sent. */
function serve(...replies: (() => Response)[]) {
  const sent: { url: string; headers: Record<string, string>; body: any }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) });
    return replies[Math.min(sent.length, replies.length) - 1]!();
  });
  return sent;
}

const fake = (id: string, step: () => AsyncIterable<StepEvent>) =>
  new (class extends BaseProvider {
    readonly id = id;
    readonly model = id;
    readonly billable = true;
    step(_req: StepRequest) {
      return step();
    }
  })();
const backup = () => fake("backup", async function* () {
  yield { type: "usage", usage: { model: "backup", billable: true, inputTokens: { reported: 1, estimated: 0 }, outputTokens: { reported: 1, estimated: 0 }, cachedInputTokens: 0 } };
  yield { type: "text", delta: "from backup" };
});
const route = (primary: BaseProvider, retries = 0, options?: RouterOptions) => new ResilientAIProvider([primary, backup()], retries, 1, undefined, options);

async function collect(events: AsyncIterable<AgentEvent>) {
  const out: AgentEvent[] = [];
  let error: unknown;
  try {
    for await (const e of events) out.push(e);
  } catch (e) {
    error = e;
  }
  return { out, error, text: out.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join("") };
}

describe("fallback", () => {
  it.each([400, 401, 403, 404, 413, 429, 500, 503])("moves to the next provider after HTTP %i", async (status) => {
    serve(() => httpError(status));
    expect((await route(groq()).generate(base)).text).toBe("from backup");
  });

  it.each(["InferenceUpstreamError: 500 internal error", "3007: request timeout", "network connection lost", "5007 no such model"])(
    "moves on after the Workers AI error %s",
    async (message) => {
      const ai = { run: async () => { throw new Error(message); } } as unknown as Ai;
      const workers = new CloudflareWorkersAIProvider(ai, "@cf/test/model");
      expect((await route(workers).generate(base)).text).toBe("from backup");
    },
  );

  it("moves on after an empty reply and still records what it used", async () => {
    serve(() => Response.json({ choices: [{ message: { content: "" } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }));
    const onExtraUsage = vi.fn();
    expect((await route(groq(), 0, { onExtraUsage }).generate(base)).text).toBe("from backup");
    expect(onExtraUsage).toHaveBeenCalledWith(expect.objectContaining({ inputTokens: { reported: 7, estimated: 0 } }));
  });

  it("gives up on a call that hangs and moves on", async () => {
    const hangs = fake("slow", async function* () {
      await new Promise(() => {});
    });
    expect((await route(hangs, 0, { timeoutMs: 20 }).generate(base)).text).toBe("from backup");
  });

  it("stops retrying when the daily budget is spent", async () => {
    const sent = serve(() => httpError(429));
    await expect(route(groq(), 5, { reserveAttempt: () => false }).generate(base)).rejects.toThrow("429");
    expect(sent).toHaveLength(1);
  });

  it("retries the failed call after a tool ran, without running the tool again", async () => {
    const execute = vi.fn(async () => ({ ok: true }));
    const sent = serve(openaiTool, () => httpError(429), () => openaiText("done"));
    const result = await collect(route(groq(), 2).generateWithTools(toolRequest(execute)));
    expect(result.text).toBe("done");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(3);
  });
});

describe("broken streams", () => {
  it("does not accept a reply that stops mid-way", async () => {
    serve(() => sse([{ choices: [{ delta: { content: "Your meeting is at" } }] }], false));
    const result = await collect(route(groq(), 2).generateWithTools(toolRequest()));
    expect(result.text).toBe("Your meeting is at");
    expect(result.error).toMatchObject({ kind: "network" });
    expect(result.out.some((e) => e.type === "usage")).toBe(true);
  });

  it("treats an empty stream as a failure", async () => {
    serve(() => sse([], false));
    expect((await collect(route(groq()).generateWithTools(toolRequest()))).text).toBe("from backup");
  });

  it("says when a reply hit the length limit", async () => {
    serve(() => openaiText("long answer", "length"));
    expect((await collect(groq().generateWithTools(toolRequest()))).text).toContain("cut off");
  });
});

describe("JSON mode", () => {
  it("is requested from Workers AI and fences are removed", async () => {
    let inputs: any;
    const ai = { run: async (_m: string, i: unknown) => { inputs = i; return { response: '```json\n{"a":1}\n```' }; } } as unknown as Ai;
    const result = await new CloudflareWorkersAIProvider(ai, "@cf/test/model").generate({ ...base, responseFormat: "json_object" });
    expect(inputs.response_format).toEqual({ type: "json_object" });
    expect(JSON.parse(result.text)).toEqual({ a: 1 });
  });

  it("is dropped for a Workers AI model that does not support it", async () => {
    let calls = 0;
    const ai = { run: async () => { if (++calls === 1) throw new Error("5025: This model doesn't support JSON Mode."); return { response: "{}" }; } } as unknown as Ai;
    expect((await new CloudflareWorkersAIProvider(ai, "@cf/test/model").generate({ ...base, responseFormat: "json_object" })).text).toBe("{}");
    expect(calls).toBe(2);
  });
});

describe("Claude", () => {
  const start = { type: "message_start", message: { usage: { input_tokens: 11, cache_read_input_tokens: 4 } } };
  const block = (index: number, content_block: unknown, ...deltas: unknown[]) => [
    { type: "content_block_start", index, content_block },
    ...deltas.map((delta) => ({ type: "content_block_delta", index, delta })),
    { type: "content_block_stop", index },
  ];
  const end = (stop_reason: string) => [{ type: "message_delta", delta: { stop_reason }, usage: { output_tokens: 9 } }, { type: "message_stop" }];
  const toolTurn = () => sse([
    start,
    ...block(0, { type: "thinking", thinking: "", signature: "" }, { type: "signature_delta", signature: "sig" }),
    ...block(1, { type: "tool_use", id: "toolu_1", name: "t", input: {} }, { type: "input_json_delta", partial_json: '{"q":' }, { type: "input_json_delta", partial_json: '"hi"}' }),
    ...end("tool_use"),
  ], false);
  const textTurn = () => sse([start, ...block(0, { type: "text", text: "" }, { type: "text_delta", text: "done" }), ...end("end_turn")], false);

  it("runs a tool exchange and replays thinking blocks unchanged", async () => {
    const execute = vi.fn(async () => ({ ok: true }));
    const sent = serve(toolTurn, textTurn);
    const result = await collect(claude().generateWithTools(toolRequest(execute)));
    expect(result.error).toBeUndefined();
    expect(result.text).toBe("done");
    expect(execute).toHaveBeenCalledWith({ q: "hi" }, "toolu_1");

    const [first, second] = sent;
    expect(first!.url).toBe("https://claude.test/messages");
    expect(first!.headers).toMatchObject({ "x-api-key": "k", "anthropic-version": "2023-06-01" });
    expect(first!.body).not.toHaveProperty("temperature");
    expect(first!.body.max_tokens).toBe(2048);
    expect(second!.body.tools).toEqual(first!.body.tools);
    expect(second!.body.messages[1].content).toEqual([
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "tool_use", id: "toolu_1", name: "t", input: { q: "hi" } },
    ]);
    expect(second!.body.messages[2]).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: '{"ok":true}' }] });
    expect(result.out.find((e) => e.type === "usage")).toMatchObject({ usage: { inputTokens: { reported: 15, estimated: 0 }, cachedInputTokens: 4 } });
  });

  it("takes over a turn another provider started", async () => {
    let first = true;
    const sent: any[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.startsWith("https://claude.test")) {
        sent.push(JSON.parse(init.body as string));
        return textTurn();
      }
      if (!first) return httpError(401);
      first = false;
      return openaiTool();
    });
    const execute = vi.fn(async () => ({ ok: true }));
    const result = await collect(new ResilientAIProvider([groq(), claude()], 0, 1).generateWithTools(toolRequest(execute)));
    expect(result.text).toBe("done");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(sent[0].messages[1].content).toEqual([{ type: "tool_use", id: "call_1", name: "t", input: {} }]);
  });

  it("maps an error sent inside a stream", async () => {
    serve(() => sse([{ type: "error", error: { type: "overloaded_error", message: "busy" } }], false));
    expect((await collect(claude().generateWithTools(toolRequest()))).error).toMatchObject({ kind: "overloaded" });
  });

  it("reads a non-streaming reply and asks for JSON in the instructions", async () => {
    const sent = serve(() => Response.json({ content: [{ type: "text", text: '{"a":1}' }], stop_reason: "end_turn", usage: { input_tokens: 2, output_tokens: 3 } }));
    expect((await claude().generate({ ...base, responseFormat: "json_object" })).text).toBe('{"a":1}');
    expect(sent[0]!.body.system).toContain("single JSON object");
  });
});

describe("registry", () => {
  it("has a key-based entry for every external provider", () => {
    for (const id of EXTERNAL_AI_PROVIDER_IDS) expect(AI_PROVIDERS[id].baseUrl).toMatch(/^https:/);
  });

  it("keeps saved keys through the migration and then accepts Claude", async () => {
    await inAgent(async (agent) => {
      const db = agent.services.db;
      db.run("DROP TABLE tal_ai_provider_credentials");
      for (const statement of MIGRATIONS.find((m) => m.version === 16)!.statements) db.run(statement);
      const keys = new AIProviderCredentials(db, "test-encryption-secret-0123456789abcdef0123456789abcdef");
      await keys.set("groq", "gsk_saved_before_upgrade");
      db.run("UPDATE tal_schema SET version = 24 WHERE id = 1");
      migrate(db);
      expect(await keys.get("groq")).toBe("gsk_saved_before_upgrade");
      await keys.set("anthropic", "sk-ant-test-key-123456");
      expect(keys.status().anthropic.configured).toBe(true);
    });
  });

  it("rejects a Workers AI model ID on another provider", async () => {
    await inAgent(async (agent) => {
      expect(() => agent.services.settings.update({ aiRouting: { chat: { provider: "anthropic", model: "@cf/test/model", retries: 1, retryDelayMs: 750, fallback: [] } } })).toThrow("Workers AI model");
    });
  });
});

it("reports a provider error with its kind", () => {
  expect(new ProviderRequestError("x", 401, "groq")).toMatchObject({ kind: "auth", retryable: false });
});
