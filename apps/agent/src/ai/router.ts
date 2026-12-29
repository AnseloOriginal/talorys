import { BaseProvider, type StepEvent, type StepRequest } from "./base";
import { type ErrorKind, errorKind, isFinal, isTransient, ProviderRequestError, type Usage } from "./provider";

const MAX_DELAY_MS = 15_000;

export interface RouterOptions {
  /** Records an extra attempt against the daily budget; false when it is spent. */
  reserveAttempt?: () => boolean;
  onExtraUsage?: (usage: Usage) => void;
  /** Deadline for one attempt. */
  timeoutMs?: number;
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });
}

/**
 * Retries and falls back one model call at a time, so a failure after a tool has run never repeats
 * the tool. Nothing is retried once text from that call has reached the owner.
 */
export class ResilientAIProvider extends BaseProvider {
  readonly id: string;
  readonly model: string;
  readonly billable: boolean;

  constructor(
    private readonly providers: BaseProvider[],
    private readonly retries: number,
    private readonly retryDelayMs: number,
    private readonly onFallback?: (from: string, to: string, reason: string) => void,
    private readonly options: RouterOptions = {},
  ) {
    super();
    const primary = providers[0];
    if (!primary) throw new Error("At least one AI provider is required.");
    this.id = primary.id;
    this.model = primary.model;
    this.billable = primary.billable;
  }

  protected override extraUsage(usage: Usage): void {
    this.options.onExtraUsage?.(usage);
  }

  async *step(req: StepRequest): AsyncIterable<StepEvent> {
    let lastError: unknown;
    let attempted = false;
    const afterTools = req.messages.some((m) => m.role === "tool");

    for (let index = req.session.provider ?? 0; index < this.providers.length; index++) {
      const provider = this.providers[index]!;
      for (let attempt = 0; attempt <= this.retries; attempt++) {
        if (attempted && this.options.reserveAttempt && !this.options.reserveAttempt()) throw lastError;
        attempted = true;

        const deadline = new AbortController();
        const timeoutMs = this.options.timeoutMs ?? (req.stream ? 180_000 : 90_000);
        const timeout = new ProviderRequestError(`${provider.id} did not respond in ${timeoutMs} ms`, 408, provider.id);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const expired = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(timeout);
            deadline.abort();
          }, timeoutMs);
        });
        expired.catch(() => {});

        let visible = false;
        let produced = false;
        const held: StepEvent[] = [];
        const events = provider.step({
          ...req,
          signal: req.signal ? AbortSignal.any([req.signal, deadline.signal]) : deadline.signal,
        })[Symbol.asyncIterator]();
        try {
          while (true) {
            // Racing covers a provider that ignores the abort signal.
            const next = await Promise.race([events.next(), expired]);
            if (next.done) break;
            const event = next.value;
            if (event.type === "text") {
              produced = true;
              visible ||= req.stream;
              yield event;
            } else if (event.type === "usage") yield event;
            else {
              // Held back until the call succeeds, so a failed attempt leaves no tool calls behind.
              produced ||= event.type === "tool-call";
              held.push(event);
            }
          }
          if (deadline.signal.aborted) throw timeout;
          if (!req.signal?.aborted) {
            const reason = held.find((e) => e.type === "finish")?.reason;
            if (req.responseFormat && reason === "length") throw new ProviderRequestError(`${provider.id} cut off its JSON`, 200, provider.id, "truncated");
            if (!produced && reason === "refusal") throw new ProviderRequestError(`${provider.id} declined`, 200, provider.id, "refusal");
            // An empty answer after tools ran is fine: the work is done.
            if (!produced && !afterTools) throw new ProviderRequestError(`${provider.id} returned an empty reply`, 200, provider.id, "empty");
          }
          req.session.provider = index;
          yield* held;
          return;
        } catch (error) {
          lastError = deadline.signal.aborted && !req.signal?.aborted ? timeout : error;
          const kind: ErrorKind = errorKind(lastError);
          if (visible || req.signal?.aborted || isFinal(kind)) throw lastError;
          if (!isTransient(kind)) break;
          const retryAfter = lastError instanceof ProviderRequestError ? (lastError.retryAfterMs ?? 0) : 0;
          if (retryAfter > MAX_DELAY_MS && index < this.providers.length - 1) break;
          if (attempt < this.retries) {
            const exponential = Math.min(MAX_DELAY_MS, this.retryDelayMs * 2 ** attempt);
            const jitter = Math.floor(Math.random() * Math.max(100, exponential * 0.2));
            await delay(Math.max(exponential + jitter, Math.min(retryAfter, MAX_DELAY_MS)), req.signal);
            if (req.signal?.aborted) throw lastError;
          }
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      }
      const next = this.providers[index + 1];
      if (next) this.onFallback?.(provider.id, next.id, lastError instanceof Error ? lastError.message : String(lastError));
    }
    throw lastError;
  }
}
