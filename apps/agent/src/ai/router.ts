import { AppError } from "../api/errors";
import type { AgentEvent, AIProvider, GenerateRequest, ToolRequest, Usage } from "./provider";
import { ProviderRequestError } from "./provider";

function retryable(error: unknown): boolean {
  if (error instanceof ProviderRequestError) return error.retryable;
  if (error instanceof AppError && error.code === "AI_UNAVAILABLE") {
    const message = error.message.toLowerCase();
    return ["busy", "capacity", "429", "rate limit", "too many", "timeout", "temporarily", "network"].some((part) => message.includes(part));
  }
  return error instanceof TypeError;
}

/** Retrying this provider is pointless until tomorrow, but another one can still answer. */
function quotaExhausted(error: unknown): boolean {
  return error instanceof AppError && error.code === "AI_QUOTA_EXHAUSTED";
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Bounded transient retries followed by an explicitly configured provider fallback chain. */
export class ResilientAIProvider implements AIProvider {
  readonly id: string;
  readonly model: string;
  readonly billable: boolean;

  constructor(
    private readonly providers: AIProvider[],
    private readonly retries: number,
    private readonly retryDelayMs: number,
    private readonly onFallback?: (from: string, to: string, reason: string) => void,
  ) {
    const primary = providers[0];
    if (!primary) throw new Error("At least one AI provider is required.");
    this.id = primary.id;
    this.model = primary.model;
    this.billable = primary.billable;
  }

  private async call<T>(operation: (provider: AIProvider) => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let providerIndex = 0; providerIndex < this.providers.length; providerIndex++) {
      const provider = this.providers[providerIndex]!;
      for (let attempt = 0; attempt <= this.retries; attempt++) {
        try {
          return await operation(provider);
        } catch (error) {
          lastError = error;
          if (quotaExhausted(error) && providerIndex < this.providers.length - 1) break;
          if (!retryable(error)) throw error;
          if (attempt < this.retries) {
            const exponential = Math.min(15_000, this.retryDelayMs * 2 ** attempt);
            const jitter = Math.floor(Math.random() * Math.max(100, exponential * 0.2));
            await delay(exponential + jitter);
          }
        }
      }
      const next = this.providers[providerIndex + 1];
      if (next) this.onFallback?.(provider.id, next.id, lastError instanceof Error ? lastError.message : String(lastError));
    }
    throw lastError ?? new AppError("AI_UNAVAILABLE", "No configured AI provider could respond.");
  }

  generate(req: GenerateRequest): Promise<{ text: string; usage: Usage }> {
    return this.call((provider) => provider.generate(req));
  }

  async *stream(req: GenerateRequest): AsyncIterable<AgentEvent> {
    yield* this.generateWithTools({ ...req, tools: [], maxIterations: 1, toolBudgetExhausted: () => true });
  }

  async *generateWithTools(req: ToolRequest): AsyncIterable<AgentEvent> {
    let lastError: unknown;
    for (let providerIndex = 0; providerIndex < this.providers.length; providerIndex++) {
      const provider = this.providers[providerIndex]!;
      for (let attempt = 0; attempt <= this.retries; attempt++) {
        let visible = false;
        try {
          for await (const event of provider.generateWithTools(req)) {
            // Never retry or switch providers after text or a tool action has reached the owner.
            if (event.type === "text" || event.type === "tool-start" || event.type === "tool-end") visible = true;
            yield event;
          }
          return;
        } catch (error) {
          lastError = error;
          if (!visible && quotaExhausted(error) && providerIndex < this.providers.length - 1) break;
          if (visible || !retryable(error)) throw error;
          if (attempt < this.retries) {
            const exponential = Math.min(15_000, this.retryDelayMs * 2 ** attempt);
            const jitter = Math.floor(Math.random() * Math.max(100, exponential * 0.2));
            await delay(exponential + jitter);
          }
        }
      }
      const next = this.providers[providerIndex + 1];
      if (next) this.onFallback?.(provider.id, next.id, lastError instanceof Error ? lastError.message : String(lastError));
    }
    throw lastError ?? new AppError("AI_UNAVAILABLE", "No configured AI provider could respond.");
  }
}
