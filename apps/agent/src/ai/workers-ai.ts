import { generateText, type ModelMessage as SdkMessage, streamText, type ToolSet } from "ai";
import { createWorkersAI } from "workers-ai-provider";
import { BaseProvider, type FinishReason, type StepEvent, type StepRequest, type TurnMessage } from "./base";
import { classifyAiError, ProviderRequestError } from "./provider";
import { meteredBinding, stepUsage, type StepMeter } from "./workers-ai-usage";

function sdkMessages(history: TurnMessage[]): SdkMessage[] {
  return history.map((message): SdkMessage => {
    if (message.role === "tool") {
      return {
        role: "tool",
        content: message.results.map((r) => ({
          type: "tool-result" as const,
          toolCallId: r.id,
          toolName: r.name,
          output: { type: r.isError ? ("error-text" as const) : ("text" as const), value: r.content },
        })),
      };
    }
    if (message.role === "user" || !message.toolCalls) return { role: message.role, content: message.content };
    return {
      role: "assistant",
      content: [
        ...(message.content ? [{ type: "text" as const, text: message.content }] : []),
        ...message.toolCalls.map((c) => ({ type: "tool-call" as const, toolCallId: c.id, toolName: c.name, input: c.invalid ? {} : c.input })),
      ],
    };
  });
}

function finishReason(raw: string): FinishReason {
  if (raw === "length") return "length";
  if (raw === "content-filter") return "refusal";
  return raw === "tool-calls" ? "tool" : "stop";
}

/**
 * Cloudflare Workers AI through the AI SDK's official Workers AI provider.
 * Reasoning ("thinking") is disabled by default to keep Neuron usage low.
 */
export class CloudflareWorkersAIProvider extends BaseProvider {
  readonly id = "workers-ai";
  readonly billable = true;

  constructor(
    private readonly binding: Ai,
    readonly model: string,
  ) {
    super();
  }

  private createModel(steps: StepMeter[], jsonMode: boolean) {
    const workersai = createWorkersAI({ binding: meteredBinding(this.binding, steps, jsonMode) });
    return workersai(this.model as Parameters<typeof workersai>[0], {
      chat_template_kwargs: { enable_thinking: false },
    });
  }

  async *step(req: StepRequest): AsyncIterable<StepEvent> {
    let started = false;
    try {
      for await (const event of this.call(req, !!req.responseFormat)) {
        started ||= event.type !== "usage";
        yield event;
      }
    } catch (error) {
      // Not every model supports JSON mode; those are asked again without it.
      if (!req.responseFormat || started || !(error instanceof ProviderRequestError && error.providerId === "json-mode")) throw error;
      yield* this.call(req, false);
    }
  }

  private async *call(req: StepRequest, jsonMode: boolean): AsyncIterable<StepEvent> {
    const steps: StepMeter[] = [];
    const tools: ToolSet = {};
    // No `execute`: the shared loop runs tools.
    for (const t of req.tools) tools[t.name] = { description: t.description, inputSchema: t.inputSchema } as ToolSet[string];
    const options = {
      model: this.createModel(steps, jsonMode),
      instructions: req.system,
      messages: sdkMessages(req.messages),
      maxOutputTokens: req.maxOutputTokens,
      temperature: req.temperature,
      abortSignal: req.signal,
      // Retries would be model calls the daily budget cannot see; the router counts its own.
      maxRetries: 0,
      ...(req.tools.length ? { tools, toolChoice: req.toolChoice } : {}),
    };
    const fail = (error: unknown) =>
      jsonMode && /json mode|response_format|5025/i.test(String(error instanceof Error ? error.message : error))
        ? new ProviderRequestError("JSON mode is not supported", 400, "json-mode")
        : classifyAiError(error);
    const finish = (reason: string): StepEvent => ({ type: "finish", reason: finishReason(reason), origin: `${this.id}:${this.model}` });

    if (!req.stream) {
      let result: Awaited<ReturnType<typeof generateText>>;
      try {
        result = await generateText(options);
      } catch (error) {
        // A call that reached the binding is metered even when it fails (docs/architecture.md).
        if (steps[0]) yield { type: "usage", usage: stepUsage(this.model, steps[0], 0) };
        throw fail(error);
      }
      yield { type: "usage", usage: stepUsage(this.model, steps[0]!, result.text.length + (result.reasoningText?.length ?? 0)) };
      if (result.text) yield { type: "text", delta: result.text };
      yield finish(result.finishReason);
      return;
    }

    let streamError: unknown = null;
    let outputChars = 0;
    let reason = "stop";
    const result = streamText({
      ...options,
      onError: ({ error }: { error: unknown }) => {
        streamError = error;
      },
    });

    let failure: unknown = null;
    try {
      for await (const part of result.fullStream) {
        switch (part.type) {
          case "reasoning-delta":
            outputChars += part.text.length;
            break;
          case "text-delta":
            outputChars += part.text.length;
            if (part.text) yield { type: "text", delta: part.text };
            break;
          case "tool-call": {
            outputChars += JSON.stringify({ name: part.toolName, input: part.input }).length;
            const bad = part as { invalid?: boolean; error?: unknown };
            const invalid = bad.invalid ? (bad.error instanceof Error ? bad.error.message : "The model returned an invalid tool call.") : undefined;
            yield { type: "tool-call", call: { id: part.toolCallId, name: part.toolName, input: part.input, invalid } };
            break;
          }
          case "finish-step":
            reason = part.finishReason;
            break;
          case "error":
            throw part.error;
          default:
            break;
        }
      }
    } catch (error) {
      failure = error;
    }
    failure ??= streamError;
    // A call that started is metered before any error is rethrown: after a quiet abort, a stream
    // error or a failed call (docs/architecture.md).
    if (steps[0]) yield { type: "usage", usage: stepUsage(this.model, steps[0], outputChars) };
    if (failure) throw fail(failure);
    if (steps[0]?.completed === false && !req.signal?.aborted) {
      throw new ProviderRequestError("Workers AI stream ended before the reply was finished", 0, this.id);
    }
    yield finish(reason);
  }
}
