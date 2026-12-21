import { z } from "zod";
import type { AgentEvent, AIProvider, GenerateRequest, ToolRequest, Usage } from "./provider";
import { estimateTokens, modelUsage, ProviderRequestError, tokenCount, tokens } from "./provider";

export { ProviderRequestError };

type OpenAIMessage = Record<string, unknown>;
type ToolCallDraft = { index: number; id: string; name: string; arguments: string; extraContent?: unknown };

function usageFrom(
  model: string,
  input: unknown,
  output: unknown,
  fallbackInput: string | number,
  fallbackOutput: string | number,
): Usage {
  const inputTokens = tokenCount(input);
  const outputTokens = tokenCount(output);
  return modelUsage(
    model,
    true,
    tokens(inputTokens, estimateTokens(fallbackInput)),
    tokens(outputTokens, estimateTokens(fallbackOutput)),
  );
}

function errorText(value: unknown, fallback: string): string {
  // Gemini wraps HTTP error bodies in an array.
  if (Array.isArray(value)) return errorText(value[0], fallback);
  if (value && typeof value === "object") {
    const row = value as { error?: { message?: unknown }; message?: unknown };
    if (typeof row.error?.message === "string") return row.error.message.slice(0, 1000);
    if (typeof row.message === "string") return row.message.slice(0, 1000);
  }
  return fallback;
}

async function* sseData(response: Response): AsyncGenerator<string> {
  if (!response.body) throw new Error("The AI provider returned an empty stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        let line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (!line) {
          if (data.length) {
            const frame = data.join("\n");
            data = [];
            yield frame;
          }
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).trimStart());
        }
        newline = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.startsWith("data:")) data.push(buffer.slice(5).trimStart());
    if (data.length) yield data.join("\n");
  } finally {
    reader.releaseLock();
  }
}

/**
 * Groq and Gemini expose OpenAI-compatible Chat Completions endpoints.
 * This adapter intentionally uses fetch rather than adding large SDK dependencies to the Worker.
 */
export class OpenAICompatibleProvider implements AIProvider {
  readonly billable = true;

  constructor(
    readonly id: "groq" | "gemini",
    readonly model: string,
    private readonly apiKey: string,
    private readonly baseUrl: string,
  ) {}

  private async post(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
          accept: body.stream === true ? "text/event-stream" : "application/json",
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new ProviderRequestError(
        error instanceof Error ? error.message : "Could not reach the AI provider.",
        0,
        this.id,
      );
    }
    if (!response.ok) {
      let detail = "";
      try { detail = errorText(await response.json(), response.statusText); }
      catch { detail = response.statusText; }
      throw new ProviderRequestError(
        `${this.id} returned HTTP ${response.status}: ${detail}`,
        response.status,
        this.id,
      );
    }
    return response;
  }

  async generate(req: GenerateRequest): Promise<{ text: string; usage: Usage }> {
    const input = [req.system, ...req.messages.map((message) => message.content)].join("\n");
    const response = await this.post({
      model: this.model,
      messages: [{ role: "system", content: req.system }, ...req.messages],
      max_tokens: req.maxOutputTokens,
      temperature: req.temperature,
      ...(req.responseFormat ? { response_format: { type: req.responseFormat } } : {}),
      stream: false,
    }, req.signal);
    const result = await response.json() as {
      choices?: Array<{
        finish_reason?: unknown;
        message?: {
          content?: unknown;
          refusal?: unknown;
          reasoning_content?: unknown;
        };
      }>;
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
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
    if (!text.trim()) {
      const messageKeys = message && typeof message === "object" ? Object.keys(message).join(",") : "missing";
      const finishReason = typeof choice?.finish_reason === "string" ? choice.finish_reason : "unknown";
      const contentType = raw === null ? "null" : Array.isArray(raw) ? "array" : typeof raw;
      const refusal = typeof message?.refusal === "string" ? message.refusal.slice(0, 160) : "";
      const reasoningLength = typeof message?.reasoning_content === "string" ? message.reasoning_content.length : 0;
      const completionTokens = typeof result.usage?.completion_tokens === "number" ? result.usage.completion_tokens : "unknown";
      throw new Error(
        `The ${this.id} model "${this.model}" returned no message text (finish_reason=${finishReason}, content_type=${contentType}, completion_tokens=${completionTokens}, reasoning_chars=${reasoningLength}, message_fields=${messageKeys}${refusal ? `, refusal=${refusal}` : ""}).`,
      );
    }
    return {
      text,
      usage: usageFrom(this.model, result.usage?.prompt_tokens, result.usage?.completion_tokens, input, text),
    };
  }

  async *stream(req: GenerateRequest): AsyncIterable<AgentEvent> {
    yield* this.generateWithTools({
      ...req,
      tools: [],
      maxIterations: 1,
      toolBudgetExhausted: () => true,
    });
  }

  async *generateWithTools(req: ToolRequest): AsyncIterable<AgentEvent> {
    const messages: OpenAIMessage[] = [
      { role: "system", content: req.system },
      ...req.messages.map((message) => ({ role: message.role, content: message.content })),
    ];
    const toolsByName = new Map(req.tools.map((tool) => [tool.name, tool]));

    for (let step = 0; step < req.maxIterations; step++) {
      if (step > 0 && req.reserveNextStep && !req.reserveNextStep()) break;
      if (req.signal?.aborted) throw new DOMException("The request was cancelled.", "AbortError");

      const allowTools = req.tools.length > 0 && step < req.maxIterations - 1 && !req.toolBudgetExhausted();
      const requestBody: Record<string, unknown> = {
        model: this.model,
        messages,
        max_tokens: req.maxOutputTokens,
        temperature: req.temperature,
        stream: true,
        stream_options: { include_usage: true },
      };
      if (allowTools) {
        requestBody.tools = req.tools.map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: z.toJSONSchema(tool.inputSchema),
          },
        }));
        requestBody.tool_choice = "auto";
      }

      const response = await this.post(requestBody, req.signal);
      let assistantText = "";
      let outputChars = 0;
      let usageInput: unknown;
      let usageOutput: unknown;
      const calls = new Map<number, ToolCallDraft>();

      for await (const frame of sseData(response)) {
        if (frame === "[DONE]") break;
        let event: {
          choices?: Array<{
            delta?: {
              content?: unknown;
              tool_calls?: Array<{
                index?: number;
                id?: string;
                extra_content?: unknown;
                function?: { name?: string; arguments?: string };
              }>;
            };
          }>;
          usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
          error?: { message?: unknown; code?: unknown };
        };
        try { event = JSON.parse(frame) as typeof event; }
        catch { continue; }
        // A provider can fail after answering 200, by sending an error frame.
        if (event.error) {
          const code = typeof event.error.code === "number" ? event.error.code : 502;
          throw new ProviderRequestError(`${this.id} stream failed: ${errorText(event, "unknown error")}`, code, this.id);
        }
        usageInput = event.usage?.prompt_tokens ?? usageInput;
        usageOutput = event.usage?.completion_tokens ?? usageOutput;
        const delta = event.choices?.[0]?.delta;
        if (typeof delta?.content === "string" && delta.content) {
          assistantText += delta.content;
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

      const orderedCalls = [...calls.values()].sort((a, b) => a.index - b.index);
      const callText = orderedCalls.map((call) => JSON.stringify({ name: call.name, arguments: call.arguments })).join("");
      outputChars += callText.length;
      const inputText = messages.map((message) => String(message.content ?? "")).join("\n");
      yield {
        type: "usage",
        usage: usageFrom(this.model, usageInput, usageOutput, `${req.system}\n${inputText}`, outputChars),
      };

      if (!orderedCalls.length) break;

      // The assistant call and its tool result must carry the same id.
      for (const call of orderedCalls) call.id ||= `${this.id}_${step}_${call.index}`;

      messages.push({
        role: "assistant",
        content: assistantText || null,
        tool_calls: orderedCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: call.arguments },
          // Gemini's thought signature lives here and must be sent back unchanged.
          ...(call.extraContent !== undefined ? { extra_content: call.extraContent } : {}),
        })),
      });

      for (const call of orderedCalls) {
        const { id } = call;
        let input: unknown;
        try { input = JSON.parse(call.arguments || "{}"); }
        catch {
          const message = "The model returned invalid JSON for this tool call.";
          yield { type: "tool-start", id, name: call.name, input: call.arguments };
          yield { type: "tool-end", id, name: call.name, output: null, error: message };
          messages.push({ role: "tool", tool_call_id: id, content: JSON.stringify({ error: message }) });
          continue;
        }
        yield { type: "tool-start", id, name: call.name, input };
        const tool = toolsByName.get(call.name);
        if (!tool) {
          const message = `The requested tool “${call.name}” is not available.`;
          yield { type: "tool-end", id, name: call.name, output: null, error: message };
          messages.push({ role: "tool", tool_call_id: id, content: JSON.stringify({ error: message }) });
          continue;
        }
        try {
          const output = await tool.execute(input, id);
          yield { type: "tool-end", id, name: call.name, output };
          let serialized = "";
          try { serialized = JSON.stringify(output); }
          catch { serialized = String(output); }
          messages.push({ role: "tool", tool_call_id: id, content: serialized.slice(0, 20_000) });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          yield { type: "tool-end", id, name: call.name, output: null, error: message };
          messages.push({ role: "tool", tool_call_id: id, content: JSON.stringify({ error: message }) });
        }
      }
    }
  }
}
