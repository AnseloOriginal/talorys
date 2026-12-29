import { z } from "zod";
import type { AgentEvent, AIProvider, GenerateRequest, ToolRequest, Usage } from "./provider";
import { withUsage } from "./provider";

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
  /** Set when the model's arguments could not be used; the tool is not run. */
  invalid?: string;
  /** Opaque data the same provider and model need back (Gemini's thought signature). */
  providerData?: unknown;
}

export type TurnMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[]; origin?: string; providerData?: unknown }
  | { role: "tool"; results: { id: string; name: string; content: string; isError: boolean }[] };

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: z.ZodType;
}

export interface StepRequest extends Omit<GenerateRequest, "messages"> {
  messages: TurnMessage[];
  tools: ToolSpec[];
  /** Tools stay declared when "none", because histories with tool calls require them. */
  toolChoice: "auto" | "none";
  stream: boolean;
  /** Lets a router stay on the provider that last worked for the rest of the turn. */
  session: { provider?: number };
}

export type FinishReason = "stop" | "tool" | "length" | "refusal";

export type StepEvent =
  | { type: "text"; delta: string }
  | { type: "tool-call"; call: ToolCall }
  | { type: "usage"; usage: Usage }
  | { type: "finish"; reason: FinishReason; origin: string; providerData?: unknown };

/** JSON Schema for a tool's arguments. "input" keeps fields that have defaults optional. */
export function toolSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>;
  return rest;
}

/** Drops Markdown fences and commentary around a JSON object. */
function jsonOnly(text: string): string {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  return start >= 0 && end > start ? text.slice(start, end + 1) : text;
}

const CUT_OFF_NOTE = "\n\n_(This reply was cut off at the length limit.)_";

/** The one tool loop. Subclasses implement `step`: exactly one model call, no tool execution. */
export abstract class BaseProvider implements AIProvider {
  abstract readonly id: string;
  abstract readonly model: string;
  abstract readonly billable: boolean;

  abstract step(req: StepRequest): AsyncIterable<StepEvent>;

  /** Receives usage from failed attempts that `generate` cannot return to its caller. */
  protected extraUsage(_usage: Usage): void {}

  async generate(req: GenerateRequest): Promise<{ text: string; usage: Usage }> {
    let text = "";
    const usages: Usage[] = [];
    try {
      for await (const event of this.step({ ...req, tools: [], toolChoice: "none", stream: false, session: {} })) {
        if (event.type === "text") text += event.delta;
        else if (event.type === "usage") usages.push(event.usage);
      }
    } catch (error) {
      const last = usages.pop();
      for (const usage of usages) this.extraUsage(usage);
      throw error instanceof Error ? withUsage(error, last) : error;
    }
    const usage = usages.pop();
    if (!usage) throw new DOMException("The request was cancelled.", "AbortError");
    for (const earlier of usages) this.extraUsage(earlier);
    return { text: req.responseFormat ? jsonOnly(text) : text, usage };
  }

  async *stream(req: GenerateRequest): AsyncIterable<AgentEvent> {
    yield* this.generateWithTools({ ...req, tools: [], maxIterations: 1, toolBudgetExhausted: () => true });
  }

  async *generateWithTools(req: ToolRequest): AsyncIterable<AgentEvent> {
    const messages: TurnMessage[] = req.messages.map((m) => ({ role: m.role, content: m.content }));
    const toolsByName = new Map(req.tools.map((tool) => [tool.name, tool]));
    const session: StepRequest["session"] = {};

    for (let step = 0; step < req.maxIterations; step++) {
      if (step > 0 && req.reserveNextStep && !req.reserveNextStep()) break;
      // Ends quietly, like an aborted stream: the caller checks its own signal.
      if (req.signal?.aborted) return;

      const calls: ToolCall[] = [];
      let text = "";
      let finish: Extract<StepEvent, { type: "finish" }> | undefined;
      for await (const event of this.step({
        ...req,
        messages,
        tools: req.tools,
        toolChoice: step < req.maxIterations - 1 && !req.toolBudgetExhausted() ? "auto" : "none",
        stream: true,
        session,
      })) {
        if (event.type === "text") {
          text += event.delta;
          yield event;
        } else if (event.type === "usage") yield event;
        else if (event.type === "tool-call") calls.push(event.call);
        else finish = event;
      }

      if (!calls.length) {
        if (finish?.reason === "length" && text) yield { type: "text", delta: CUT_OFF_NOTE };
        break;
      }

      messages.push({ role: "assistant", content: text, toolCalls: calls, origin: finish?.origin, providerData: finish?.providerData });
      const results: Extract<TurnMessage, { role: "tool" }>["results"] = [];
      for (const { id, name, input, invalid } of calls) {
        yield { type: "tool-start", id, name, input };
        const tool = toolsByName.get(name);
        let error = invalid ?? (tool ? undefined : `The requested tool “${name}” is not available.`);
        let output: unknown = null;
        if (!error) {
          try {
            output = await tool!.execute(input, id);
          } catch (failure) {
            error = failure instanceof Error ? failure.message : String(failure);
          }
        }
        yield { type: "tool-end", id, name, output, ...(error ? { error } : {}) };
        let content: string;
        try {
          content = JSON.stringify(error ? { error } : output) ?? "null";
        } catch {
          content = String(output);
        }
        results.push({ id, name, content: content.slice(0, 20_000), isError: !!error });
      }
      messages.push({ role: "tool", results });
    }
  }
}
