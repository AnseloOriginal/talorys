import { BaseProvider, type FinishReason, type StepEvent, type StepRequest, toolSchema, type TurnMessage } from "./base";
import { postJson } from "./http";
import { estimateTokens, modelUsage, ProviderRequestError, tokenCount, tokens } from "./provider";
import { sseData } from "./sse";

type Block = Record<string, unknown> & { type: string };
type RawUsage = { input_tokens?: unknown; output_tokens?: unknown; cache_read_input_tokens?: unknown; cache_creation_input_tokens?: unknown };

const ERROR_STATUS: Record<string, number> = { authentication_error: 401, permission_error: 403, not_found_error: 404, request_too_large: 413, rate_limit_error: 429, overloaded_error: 529, invalid_request_error: 400 };

function finishReason(raw: unknown): FinishReason {
  if (raw === "max_tokens" || raw === "model_context_window_exceeded") return "length";
  if (raw === "refusal") return "refusal";
  return raw === "tool_use" ? "tool" : "stop";
}

const safeId = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, "_");

/**
 * Claude through its native Messages API.
 * No sampling parameters: current models reject them.
 */
export class AnthropicProvider extends BaseProvider {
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

  private messages(history: TurnMessage[]) {
    const origin = `${this.id}:${this.model}`;
    return history.map((message) => {
      if (message.role === "tool") {
        return { role: "user", content: message.results.map((r) => ({ type: "tool_result", tool_use_id: safeId(r.id), content: r.content, ...(r.isError ? { is_error: true } : {}) })) };
      }
      if (message.role === "user" || !message.toolCalls) return { role: message.role, content: message.content };
      // Thinking blocks must go back exactly as received, and only to the model that wrote them.
      if (message.origin === origin && message.providerData) return { role: "assistant", content: message.providerData };
      return {
        role: "assistant",
        content: [
          ...(message.content ? [{ type: "text", text: message.content }] : []),
          ...message.toolCalls.map((c) => ({ type: "tool_use", id: safeId(c.id), name: c.name, input: c.input && typeof c.input === "object" ? c.input : {} })),
        ],
      };
    });
  }

  async *step(req: StepRequest): AsyncIterable<StepEvent> {
    const messages = this.messages(req.messages);
    // The API has no schema-free JSON mode, so ask for it in the instructions.
    const system = req.responseFormat ? `${req.system}\n\nRespond with a single JSON object and nothing else.` : req.system;
    const body: Record<string, unknown> = {
      model: this.model,
      system,
      messages,
      max_tokens: Math.max(req.maxOutputTokens, this.minOutputTokens),
      stream: req.stream,
    };
    if (req.tools.length) {
      body.tools = req.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: toolSchema(tool.inputSchema) }));
      body.tool_choice = { type: req.toolChoice };
    }

    const response = await postJson(this.id, `${this.baseUrl.replace(/\/$/, "")}/messages`, { "x-api-key": this.apiKey, "anthropic-version": "2023-06-01" }, body, req.signal);
    const inputEstimate = estimateTokens(JSON.stringify({ system, messages, tools: body.tools }));
    const blocks: (Block & { json?: string })[] = [];
    let raw: RawUsage = {};
    let stop: unknown;
    let outputChars = 0;

    const usage = (): StepEvent => {
      const input = tokenCount(raw.input_tokens);
      const cached = tokenCount(raw.cache_read_input_tokens) ?? 0;
      // Anthropic counts cache traffic apart from input_tokens; Talorys counts it inside.
      const total = input === undefined ? undefined : input + cached + (tokenCount(raw.cache_creation_input_tokens) ?? 0);
      return { type: "usage", usage: modelUsage(this.model, true, tokens(total, inputEstimate), tokens(tokenCount(raw.output_tokens), estimateTokens(outputChars)), cached) };
    };

    try {
      if (req.stream) {
        let done = false;
        for await (const frame of sseData(response)) {
          let event: {
            type?: string;
            index?: number;
            message?: { usage?: RawUsage };
            content_block?: Block;
            delta?: { type?: string; text?: string; thinking?: string; signature?: string; partial_json?: string; stop_reason?: unknown };
            usage?: RawUsage;
            error?: { type?: string; message?: string };
          };
          try { event = JSON.parse(frame) as typeof event; }
          catch { continue; }
          if (event.type === "error") {
            const status = ERROR_STATUS[event.error?.type ?? ""] ?? 500;
            throw new ProviderRequestError(`${this.id} stream failed: ${event.error?.message ?? "unknown error"}`, status, this.id);
          }
          if (event.type === "message_start") raw = { ...raw, ...event.message?.usage, output_tokens: undefined };
          else if (event.type === "content_block_start" && event.content_block) blocks[event.index ?? 0] = { ...event.content_block };
          else if (event.type === "content_block_delta" && event.delta) {
            const block = blocks[event.index ?? 0];
            const delta = event.delta;
            if (!block) continue;
            outputChars += (delta.text ?? delta.thinking ?? delta.partial_json ?? "").length;
            if (delta.type === "text_delta" && delta.text) {
              block.text = `${block.text ?? ""}${delta.text}`;
              yield { type: "text", delta: delta.text };
            } else if (delta.type === "thinking_delta") block.thinking = `${block.thinking ?? ""}${delta.thinking ?? ""}`;
            else if (delta.type === "signature_delta") block.signature = delta.signature;
            else if (delta.type === "input_json_delta") block.json = `${block.json ?? ""}${delta.partial_json ?? ""}`;
          } else if (event.type === "message_delta") {
            stop = event.delta?.stop_reason ?? stop;
            raw = { ...raw, ...event.usage };
          } else if (event.type === "message_stop") {
            done = true;
            break;
          }
        }
        if (!done) throw new ProviderRequestError(`${this.id} stream ended before the reply was finished`, 0, this.id);
      } else {
        const result = await response.json() as { content?: Block[]; stop_reason?: unknown; usage?: RawUsage };
        blocks.push(...(result.content ?? []));
        stop = result.stop_reason;
        raw = result.usage ?? {};
        for (const block of blocks) {
          if (block.type === "text" && typeof block.text === "string" && block.text) {
            outputChars += block.text.length;
            yield { type: "text", delta: block.text };
          }
        }
      }
    } catch (error) {
      yield usage();
      throw error;
    }
    yield usage();

    const replay: Block[] = [];
    for (const block of blocks.filter(Boolean)) {
      const { json, ...rest } = block;
      if (block.type === "tool_use") {
        let input: unknown = block.input ?? {};
        let invalid: string | undefined;
        if (json) {
          try { input = JSON.parse(json); }
          catch { invalid = "The model returned invalid JSON for this tool call."; }
        }
        replay.push({ ...rest, input: invalid ? {} : input } as Block);
        yield { type: "tool-call", call: { id: String(block.id), name: String(block.name), input: invalid ? json : input, invalid } };
      } else if (block.type !== "text" || block.text) replay.push(rest as Block);
    }
    yield { type: "finish", reason: finishReason(stop), origin: `${this.id}:${this.model}`, providerData: replay };
  }
}
