import { CSRF_HEADER, type ApiErrorBody, type ApiErrorCode, type ApiErrorReason, type ChatStreamEvent } from "@talorys/shared";
import { i18nNow } from "./i18n";
import {
  acknowledgeMutations,
  clearLocalData,
  getMeta,
  localStoreAvailable,
  pendingMutations,
  setMeta,
} from "./local-store";
import { cacheApiResponse, canCachePath, isOffline, localMutation, offlineRead } from "./offline-data";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly details?: unknown,
    readonly reason?: ApiErrorReason,
  ) {
    super(message);
  }
}

type Listener = () => void;
const unauthorizedListeners = new Set<Listener>();
export function onUnauthorized(fn: Listener): () => void {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
}

/** The request never got an answer: the device is offline or Talorys can't be reached. */
export class NetworkError extends Error {}

/** `fetch` and body reads reject with a bare TypeError ("Failed to fetch"), which means nothing to the owner. */
function rethrowNetworkFailure(error: unknown): never {
  if (error instanceof TypeError) throw new NetworkError(i18nNow().t("common.connectionFailed"));
  throw error;
}

async function toApiError(res: Response): Promise<ApiError> {
  let body: Partial<ApiErrorBody> = {};
  try {
    body = (await res.json()) as ApiErrorBody;
  } catch {
    /* non-JSON error */
  }
  const code = body.error?.code ?? (res.status === 401 ? "UNAUTHORIZED" : "INTERNAL_ERROR");
  const message =
    body.error?.message ??
    (res.status >= 500 ? i18nNow().t("common.temporarilyUnavailable") : i18nNow().t("common.requestFailed", { status: res.status }));
  return new ApiError(res.status, code, message, body.error?.details, body.error?.reason);
}

async function request<T>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init.method ?? "GET",
    credentials: "same-origin",
    headers: {
      [CSRF_HEADER]: "1",
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: init.signal,
  }).catch(rethrowNetworkFailure);
  if (!res.ok) {
    const error = await toApiError(res);
    if (res.status === 401 && !path.startsWith("/auth/")) for (const fn of unauthorizedListeners) fn();
    throw error;
  }
  return (await res.json()) as T;
}

let flushing = false;

function signalSyncChange(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("talorys:sync"));
}

export async function flushOutbox(mutationIds?: string[]): Promise<void> {
  if (!localStoreAvailable() || isOffline() || flushing) return;
  flushing = true;
  try {
    const pending = await pendingMutations();
    const selected = mutationIds ? new Set(mutationIds) : undefined;
    const records = selected ? pending.filter((record) => selected.has(record.mutation_id)) : pending;
    for (const record of records) {
      const response = await request<{ results: { mutation_id: string }[] }>("/sync", {
        method: "POST",
        body: { mutations: [record.mutation] },
      });
      await acknowledgeMutations(response.results.map((result) => result.mutation_id));
    }
    if (records.length) {
      const snapshot = await request("/sync/snapshot");
      await cacheApiResponse("/sync/snapshot", snapshot);
      signalSyncChange();
    }
  } finally {
    flushing = false;
  }
}

interface OfflineSession {
  authenticated: true;
  configured: boolean;
  agent_name?: string;
  theme?: "system" | "light" | "dark";
  language?: string;
  verified_at: string;
  expires_at?: string;
}

function isValidOfflineSession(session: OfflineSession | undefined): session is OfflineSession {
  const verifiedAt = session ? Date.parse(session.verified_at) : Number.NaN;
  if (!session?.authenticated || !Number.isFinite(verifiedAt) || Date.now() - verifiedAt > 14 * 24 * 3600_000) return false;
  return !session.expires_at || Date.parse(session.expires_at) > Date.now();
}

/** JSON API call with a persistent read cache and an offline write queue for core work data. */
export async function api<T>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const method = init.method ?? "GET";
  if (method === "POST" && path === "/auth/logout" && localStoreAvailable()) await clearLocalData();

  if (method !== "GET" && localStoreAvailable()) {
    const local = await localMutation(path, method, init.body);
    if (local.handled) {
      signalSyncChange();
      if (!isOffline()) {
        try {
        await flushOutbox(local.mutationIds);
        } catch (error) {
          if (!(error instanceof NetworkError)) throw error;
        }
      }
      return local.value as T;
    }
  } else if (isOffline()) {
    if (path === "/auth/session") {
      const cachedSession = await getMeta<OfflineSession>("offline-session");
      if (isValidOfflineSession(cachedSession)) return cachedSession as T;
    }
    const cached = await offlineRead<T>(path);
    if (cached !== undefined) return cached;
    throw new NetworkError(i18nNow().t("common.connectionFailed"));
  }

  try {
    const result = await request<T>(path, init);
    if (method === "GET" && localStoreAvailable() && canCachePath(path)) {
      await cacheApiResponse(path, result).catch((error: unknown) => console.error("Could not update the local read cache.", error));
    }
    if (method === "GET" && path === "/auth/session" && (result as { authenticated?: boolean }).authenticated && localStoreAvailable()) {
      await setMeta("offline-session", {
        ...(result as Omit<OfflineSession, "verified_at">),
        authenticated: true,
        verified_at: new Date().toISOString(),
      });
    }
    if (method === "POST" && path === "/auth/login" && localStoreAvailable()) {
      await setMeta("offline-session", {
        authenticated: true,
        configured: true,
        verified_at: new Date().toISOString(),
        expires_at: (result as { expires_at?: string }).expires_at,
      });
    }
    return result;
  } catch (error) {
    if (method === "GET" && error instanceof NetworkError) {
      if (path === "/auth/session") {
        const cachedSession = await getMeta<OfflineSession>("offline-session");
        if (isValidOfflineSession(cachedSession)) return cachedSession as T;
      }
      const cached = await offlineRead<T>(path);
      if (cached !== undefined) return cached;
    }
    throw error;
  }
}

/**
 * POSTs a chat message and consumes the Server-Sent Events response incrementally.
 */
export async function streamChat(
  payload: { conversation_id?: string; message: string; retry?: boolean },
  onEvent: (event: ChatStreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch("/api/chat", {
    method: "POST",
    credentials: "same-origin",
    headers: { [CSRF_HEADER]: "1", "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify(payload),
    signal,
  }).catch(rethrowNetworkFailure);
  if (!res.ok || !res.body) {
    const error = await toApiError(res);
    if (res.status === 401) for (const fn of unauthorizedListeners) fn();
    throw error;
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read().catch(rethrowNetworkFailure);
    if (done) break;
    buffer += value;
    let boundary: number;
    while ((boundary = buffer.indexOf("\n\n")) !== -1) {
      const raw = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const data = raw
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (!data) continue;
      try {
        onEvent(JSON.parse(data) as ChatStreamEvent);
      } catch {
        /* ignore malformed frame */
      }
    }
  }
}
