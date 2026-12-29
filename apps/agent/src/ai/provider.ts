import type { z } from "zod";
import { AI_PROVIDERS, type AIProviderId } from "@talorys/shared";
import { AppError } from "../api/errors";

export interface ModelMessage {
  role: "user" | "assistant";
  content: string;
}

export interface GenerateRequest {
  system: string;
  messages: ModelMessage[];
  maxOutputTokens: number;
  temperature?: number;
  /** Request provider-enforced JSON output when supported. */
  responseFormat?: "json_object";
  signal?: AbortSignal;
}

export interface TokenUsage {
  reported: number;
  estimated: number;
}

/** Additive usage for one model step, never a cumulative turn total. */
export interface Usage {
  model: string;
  billable: boolean;
  inputTokens: TokenUsage;
  outputTokens: TokenUsage;
  /** Cache reads are a subset of reported input tokens, not additional tokens. */
  cachedInputTokens: number;
}

/** A tool as seen by a provider. Execution limits are enforced by the caller-supplied `execute`. */
export interface ProviderTool {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  execute: (input: unknown, callId: string) => Promise<unknown>;
}

export interface ToolRequest extends GenerateRequest {
  tools: ProviderTool[];
  /** Maximum model round-trips (each may contain several tool calls). */
  maxIterations: number;
  /** Returns true when no further tool calls are allowed; the model must then answer in text. */
  toolBudgetExhausted: () => boolean;
  /**
   * Called before every model call after the first; it records the call against the
   * daily budget and returns false when the budget is spent, which ends the turn.
   */
  reserveNextStep?: () => boolean;
}

export type AgentEvent =
  | { type: "text"; delta: string }
  | { type: "tool-start"; id: string; name: string; input: unknown }
  | { type: "tool-end"; id: string; name: string; output: unknown; error?: string }
  | { type: "usage"; usage: Usage };

/**
 * What features use. Real providers extend `BaseProvider` and only implement one model call.
 */
export interface AIProvider {
  readonly id: string;
  readonly model: string;
  readonly billable: boolean;
  generate(req: GenerateRequest): Promise<{ text: string; usage: Usage }>;
  stream(req: GenerateRequest): AsyncIterable<AgentEvent>;
  generateWithTools(req: ToolRequest): AsyncIterable<AgentEvent>;
}

export type ErrorKind =
  | "rate_limit" | "overloaded" | "network" | "timeout" | "empty" | "unknown"
  | "auth" | "quota" | "model_missing" | "too_large" | "bad_request" | "truncated"
  | "refusal" | "cancelled" | "fatal";

/** Worth another attempt at the same provider. */
export function isTransient(kind: ErrorKind): boolean {
  return ["rate_limit", "overloaded", "network", "timeout", "empty", "unknown"].includes(kind);
}

/** Nothing else should be tried: the owner stopped, Talorys's own limit, or the model declined. */
export function isFinal(kind: ErrorKind): boolean {
  return kind === "cancelled" || kind === "fatal" || kind === "refusal";
}

function kindOfStatus(status: number): ErrorKind {
  if (status === 0) return "network";
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "quota";
  if (status === 404) return "model_missing";
  if (status === 408) return "timeout";
  if (status === 413) return "too_large";
  if (status === 425 || status === 429) return "rate_limit";
  if (status >= 500) return "overloaded";
  return "bad_request";
}

export class ProviderRequestError extends Error {
  readonly kind: ErrorKind;
  constructor(
    message: string,
    readonly status: number,
    readonly providerId: string,
    kind?: ErrorKind,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ProviderRequestError";
    this.kind = kind ?? kindOfStatus(status);
  }
  get retryable(): boolean {
    return isTransient(this.kind);
  }
}

const appErrorKinds = new WeakMap<AppError, ErrorKind>();

export function errorKind(error: unknown): ErrorKind {
  if (error instanceof ProviderRequestError) return error.kind;
  if (error instanceof AppError) {
    if (error.code === "AI_QUOTA_EXHAUSTED") return "quota";
    if (error.code !== "AI_UNAVAILABLE") return "fatal";
    return appErrorKinds.get(error) ?? "unknown";
  }
  return error instanceof Error && error.name === "AbortError" ? "cancelled" : "unknown";
}

/** Rough token estimate (≈4 chars/token) from text or an accumulated character count. */
export function estimateTokens(text: string | number): number {
  return Math.ceil((typeof text === "number" ? text : text.length) / 4);
}

/** A provider-reported token count, or undefined unless it is a non-negative safe integer. */
export function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function tokens(reported: number | undefined, estimate: number): TokenUsage {
  return reported === undefined ? { reported: 0, estimated: estimate } : { reported, estimated: 0 };
}

const failedCallUsage = new WeakMap<object, Usage>();

/** Attaches what a failed `generate()` call consumed, so its caller can record it. */
export function withUsage<E extends Error>(error: E, usage: Usage | undefined): E {
  if (usage) failedCallUsage.set(error, usage);
  return error;
}

/** Usage attached to a failed call by `withUsage`, if any. */
export function usageOfFailure(error: unknown): Usage | undefined {
  return typeof error === "object" && error !== null ? failedCallUsage.get(error) : undefined;
}

export function modelUsage(model: string, billable: boolean, inputTokens: TokenUsage, outputTokens = tokens(0, 0), cachedInputTokens = 0): Usage {
  return { model, billable, inputTokens, outputTokens, cachedInputTokens: Math.min(cachedInputTokens, inputTokens.reported) };
}

export function estimatedUsage(provider: Pick<AIProvider, "model" | "billable">, input: string | number, output: string | number): Usage {
  return modelUsage(provider.model, provider.billable, tokens(undefined, estimateTokens(input)), tokens(undefined, estimateTokens(output)));
}

/**
 * Maps Workers AI failures onto stable application errors.
 * 4006: daily free allocation exhausted. 3040 / 429: capacity or rate limits.
 * Workers AI reports no HTTP status, so anything unrecognised counts as transient.
 */
export function classifyAiError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof ProviderRequestError) return classifyProviderError(error);
  const message = errorMessage(error);
  const lower = message.toLowerCase();
  const has = (...parts: string[]) => parts.some((part) => lower.includes(part));
  const make = (kind: ErrorKind, text: string) => {
    const appError = new AppError("AI_UNAVAILABLE", text);
    appErrorKinds.set(appError, kind);
    return appError;
  };
  if (has("4006", "free allocation", "neurons")) {
    return new AppError(
      "AI_QUOTA_EXHAUSTED",
      "Your Cloudflare account has used its Workers AI allocation for today. Tasks, notes, memories and reminders keep working; chat will resume when the quota resets.",
    );
  }
  if (has("3040", "capacity", "429", "rate limit", "too many")) return make("rate_limit", "Workers AI is busy right now. Please try again in a moment.");
  if (has("5007", "no such model", "model not found")) return make("model_missing", "The configured AI model is not available. Choose another model in Settings.");
  if (has("abort")) return make("cancelled", "The response was cancelled.");
  console.error("Workers AI error", message);
  const kind: ErrorKind = has("context window", "too large", "3006") ? "too_large" : has("5006", "invalid input") ? "bad_request" : "unknown";
  return make(kind, "The AI model could not respond. Please try again.");
}

function classifyProviderError(error: ProviderRequestError): AppError {
  const name = AI_PROVIDERS[error.providerId as AIProviderId]?.label ?? error.providerId;
  const { status, kind } = error;
  const message =
    kind === "rate_limit" ? `${name} is rate limiting requests. Please try again in a moment.`
    : kind === "auth" ? `${name} rejected the API key. Check it in Settings → AI.`
    : kind === "model_missing" ? `${name} could not find the configured model. Choose another model in Settings → AI.`
    : kind === "network" ? `The connection to ${name} failed or ended early. Please try again.`
    : kind === "timeout" ? `${name} took too long to respond. Please try again.`
    : kind === "empty" ? `${name} returned an empty reply. Please try again.`
    : kind === "truncated" ? `${name} ran out of output space before finishing. Raise the reply limit in Settings.`
    : kind === "refusal" ? `${name} declined to answer this request.`
    : `${name} could not respond (HTTP ${status}). Please try again.`;
  console.error("AI provider error", error.message);
  const appError = new AppError("AI_UNAVAILABLE", message);
  appErrorKinds.set(appError, kind);
  return appError;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause;
    return `${error.name}: ${error.message}${cause ? ` (${errorMessage(cause)})` : ""}`;
  }
  return String(error);
}
