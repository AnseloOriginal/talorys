import { BaseProvider, type FinishReason, type StepEvent, type StepRequest, toolSchema, type TurnMessage } from "./base";
import { errorText, postJson } from "./http";
import { estimateTokens, modelUsage, ProviderRequestError, tokenCount, tokens, type Usage } from "./provider";
import { sseData } from "./sse";

export { ProviderRequestError };

type OpenAIMessage = Record<string, unknown>;
type ToolCallDraft = { index: number; id: string; name: string; arguments: string; extraContent?: unknown };
type RawUsage = { prompt_tokens?: unknown; completion_tokens?: unknown };

function finishReason(raw: unknown): FinishReason {
  if (raw === "length") return "length";
  if (raw === "content_filter") return "refusal";
  return raw === "tool_calls" ? "tool" : "stop";
}

/** Chat Completions endpoints (Groq, Gemini and similar). Uses fetch to keep SDKs out of the Worker. */
export class OpenAICompatibleProvider extends BaseProvider {
  readonly billable = true;

  constructor(
    readonly id: string,
    readonly model: string,
    private readonly apiKey: string,
    private readonly baseUrl: string,
    private readonly minOutputTokens = 0,
  ) {
    super();
  }

  private messages(system: string, history: TurnMessage[]): OpenAIMessage[] {
    const origin = `${this.id}:${this.model}`;
    return [
      { role: "system", content: system },
      ...history.flatMap((message): OpenAIMessage[] => {
        if (message.role === "tool") return message.results.map((r) => ({ role: "tool", tool_call_id: r.id, content: r.content }));
        if (message.role === "user" || !message.toolCalls) return [{ role: message.role, content: message.content }];
        return [{
          role: "assistant",
          content: message.content || null,
          tool_calls: message.toolCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.input ?? {}) },
            // Gemini's thought signature lives here; it only means something to the model that made it.
            ...(message.origin === origin && call.providerData !== undefined ? { extra_content: call.providerData } : {}),
          })),
        }];
      }),
    ];
  }

  async *step(req: StepRequest): AsyncIterable<StepEvent> {
    const messages = this.messages(req.system, req.messages);
    const body: Record<string, unknown> = {
      model: this.model,
      messages,
      // Thinking counts against this limit, so a small cap can leave no room for the reply.
      max_tokens: Math.max(req.maxOutputTokens, this.minOutputTokens),
      // Recent Gemini models are tuned for their default temperature.
      ...(this.id === "gemini" ? {} : { temperature: req.temperature }),
      // Structured replies need little reasoning, and Gemini's default is slow.
      ...(this.id === "gemini" && req.responseFormat ? { reasoning_effort: "low" } : {}),
      stream: req.stream,
      ...(req.stream ? { stream_options: { include_usage: true } } : {}),
      ...(req.responseFormat ? { response_format: { type: req.responseFormat } } : {}),
    };
    if (req.tools.length) {
      body.tools = req.tools.map((tool) => ({
        type: "function",
        function: { name: tool.name, description: tool.description, parameters: toolSchema(tool.inputSchema) },
      }));
      body.tool_choice = req.toolChoice;
    }

    const response = await postJson(this.id, `${this.baseUrl.replace(/\/$/, "")}/chat/completions`, { authorization: `Bearer ${this.apiKey}` }, body, req.signal);
    const input = messages.map((message) => String(message.content ?? "")).join("\n");
    const usage = (raw: RawUsage | undefined, output: string | number): StepEvent => {
      const counted: Usage = modelUsage(
        this.model,
        true,
        tokens(tokenCount(raw?.prompt_tokens), estimateTokens(input)),
        tokens(tokenCount(raw?.completion_tokens), estimateTokens(output)),
      );
      return { type: "usage", usage: counted };
    };

    if (req.stream) yield* this.readStream(response, usage);
    else yield* this.readJson(response, usage);
  }

  private async *readJson(response: Response, usage: (raw: RawUsage | undefined, output: string) => StepEvent): AsyncIterable<StepEvent> {
    const result = await response.json() as {
      choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown; refusal?: unknown; reasoning_content?: unknown } }>;
      usage?: RawUsage;
    };
    const choice = result.choices?.[0];
    const message = choice?.message;
    const raw = message?.content;
    // Some OpenAI-compatible gateways return multimodal content as text-part arrays.
    const text = typeof raw === "string"
      ? raw
      : Array.isArray(raw)
        ? raw.map((part) => {
            if (!part || typeof part !== "object") return "";
            const item = part as { type?: unknown; text?: unknown };
            return item.type === "text" && typeof item.text === "string" ? item.text : "";
          }).join("")
        : "";
    yield usage(result.usage, text);
    if (!text.trim()) {
      const reasoning = typeof message?.reasoning_content === "string" ? message.reasoning_content.length : 0;
      const refusal = typeof message?.refusal === "string" ? message.refusal.slice(0, 160) : "";
      throw new ProviderRequestError(
        `The ${this.id} model "${this.model}" returned no message text (finish_reason=${String(choice?.finish_reason ?? "unknown")}, reasoning_chars=${reasoning}${refusal ? `, refusal=${refusal}` : ""}).`,
        200,
        this.id,
        refusal ? "refusal" : "empty",
      );
    }
    yield { type: "text", delta: text };
    yield { type: "finish", reason: finishReason(choice?.finish_reason), origin: `${this.id}:${this.model}` };
  }

  private async *readStream(response: Response, usage: (raw: RawUsage | undefined, output: number) => StepEvent): AsyncIterable<StepEvent> {
    let outputChars = 0;
    let rawUsage: RawUsage | undefined;
    let reason: unknown;
    let done = false;
    const calls = new Map<number, ToolCallDraft>();
    try {
      for await (const frame of sseData(response)) {
        if (frame === "[DONE]") {
          done = true;
          break;
        }
        let event: {
          choices?: Array<{
            finish_reason?: unknown;
            delta?: {
              content?: unknown;
              tool_calls?: Array<{ index?: number; id?: string; extra_content?: unknown; function?: { name?: string; arguments?: string } }>;
            };
          }>;
          usage?: RawUsage;
          error?: { message?: unknown; code?: unknown };
        };
        try { event = JSON.parse(frame) as typeof event; }
        catch { continue; }
        // A provider can fail after answering 200, by sending an error frame.
        if (event.error) {
          const code = typeof event.error.code === "number" ? event.error.code : 502;
          throw new ProviderRequestError(`${this.id} stream failed: ${errorText(event, "unknown error")}`, code, this.id);
        }
        rawUsage = event.usage ?? rawUsage;
        reason = event.choices?.[0]?.finish_reason ?? reason;
        const delta = event.choices?.[0]?.delta;
        if (typeof delta?.content === "string" && delta.content) {
          outputChars += delta.content.length;
          yield { type: "text", delta: delta.content };
        }
        for (const part of delta?.tool_calls ?? []) {
          // Some gateways omit `index`: a new id then means a new call.
          const index = part.index
            ?? (part.id ? [...calls.values()].find((c) => c.id === part.id)?.index ?? calls.size : Math.max(0, calls.size - 1));
          const draft = calls.get(index) ?? { index, id: "", name: "", arguments: "" };
          if (part.id) draft.id ||= part.id;
          if (part.extra_content !== undefined) draft.extraContent = part.extra_content;
          if (part.function?.name) draft.name += part.function.name;
          if (part.function?.arguments) draft.arguments += part.function.arguments;
          calls.set(index, draft);
        }
      }
      if (!done && !reason) throw new ProviderRequestError(`${this.id} stream ended before the reply was finished`, 0, this.id);
    } catch (error) {
      // The request was processed, so what it used is recorded even though it failed.
      yield usage(rawUsage, outputChars);
      throw error;
    }

    const ordered = [...calls.values()].sort((a, b) => a.index - b.index);
    yield usage(rawUsage, outputChars + ordered.map((c) => JSON.stringify({ name: c.name, arguments: c.arguments })).join("").length);
    // Call ids must be unique across the turn, so generated ones carry a random part.
    const prefix = `${this.id}_${crypto.randomUUID().slice(0, 8)}`;
    for (const draft of ordered) {
      let input: unknown;
      let invalid: string | undefined;
      try { input = JSON.parse(draft.arguments || "{}"); }
      catch {
        input = draft.arguments;
        invalid = "The model returned invalid JSON for this tool call.";
      }
      yield { type: "tool-call", call: { id: draft.id || `${prefix}_${draft.index}`, name: draft.name, input, invalid, providerData: draft.extraContent } };
    }
    yield { type: "finish", reason: finishReason(reason), origin: `${this.id}:${this.model}` };
  }
}
