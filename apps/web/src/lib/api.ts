import { CSRF_HEADER, type ApiErrorBody, type ApiErrorCode, type ApiErrorReason, type ChatStreamEvent } from "@talorys/shared";
import { i18nNow } from "./i18n";
import {
  acknowledgeMutations,
  clearLocalData,
  getMeta,
  localStoreAvailable,
  pendingMutations,
  readCachedResponse,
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

declare global {
  interface Window {
    __TAURI__?: {
      core?: {
        invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
        Channel: new <T>() => { onmessage?: (message: T) => void };
      };
    };
  }
}

interface DesktopApiResponse {
  status: number;
  body: string;
}

function isDesktopRuntime(): boolean {
  return typeof window !== "undefined" && typeof window.__TAURI__?.core?.invoke === "function";
}

async function desktopRequest(path: string, method: string, body?: unknown): Promise<Response> {
  const core = window.__TAURI__?.core;
  if (!core?.invoke) throw new NetworkError("The Talorys desktop bridge is unavailable. Restart the desktop app.");
  const token = await getMeta<string>("desktop-session-token");
  try {
    const result = await core.invoke<DesktopApiResponse>("desktop_api_request", {
      path: `/api${path}`,
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      token,
    });
    return new Response(result.body, {
      status: result.status,
      headers: { "content-type": "application/json" },
    });
  } catch (error) {
    throw new NetworkError(error instanceof Error ? error.message : String(error));
  }
}

async function request<T>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const method = init.method ?? "GET";
  const desktop = isDesktopRuntime();
  const requestPath = desktop && path === "/auth/login" ? "/auth/desktop-login" : path;
  const res = desktop
    ? await desktopRequest(requestPath, method, init.body)
    : await fetch(`/api${path}`, {
        method,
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
  const result = (await res.json()) as T & { token?: string };
  if (desktop && method === "POST" && path === "/auth/login") {
    if (!result.token) throw new ApiError(500, "INTERNAL_ERROR", "Desktop login did not return a session token.");
    await setMeta("desktop-session-token", result.token);
    delete result.token;
  }
  return result as T;
}

let flushing = false;
let flushRequested = false;

function signalSyncChange(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("talorys:sync"));
}

export async function flushOutbox(): Promise<void> {
  if (!localStoreAvailable() || isOffline()) return;
  if (flushing) {
    flushRequested = true;
    return;
  }

  flushing = true;
  let completed = false;
  try {
    for (;;) {
      flushRequested = false;
      const bucketQueue = await getMeta<{ item: Record<string, unknown>; payload: Record<string, unknown> }[]>("bucket-list-outbox") ?? [];
      for (const queued of bucketQueue) {
        const created = await request<{ item: Record<string, unknown> }>("/bucket-list", { method: "POST", body: queued.payload });
        const cached = await readCachedResponse<{ items?: Record<string, unknown>[] }>("/bucket-list");
        const serverItems = cached?.items ?? [];
        await cacheApiResponse("/bucket-list", { items: [created.item, ...serverItems.filter((item) => item.id !== created.item.id)] });
        const remaining = (await getMeta<typeof bucketQueue>("bucket-list-outbox") ?? []).filter((entry) => entry.item.id !== queued.item.id);
        await setMeta("bucket-list-outbox", remaining);
      }
      const records = await pendingMutations();
      for (const record of records) {
        const response = await request<{ results: { mutation_id: string }[] }>("/sync", {
          method: "POST",
          body: { mutations: [record.mutation] },
        });
        const acknowledged = response.results?.some((result) => result.mutation_id === record.mutation_id);
        if (!acknowledged) {
          throw new ApiError(502, "INTERNAL_ERROR", "The server did not confirm a queued change. It remains saved locally.");
        }
        await acknowledgeMutations([record.mutation_id]);
      }

      // Refresh after mutations, and also retry the first snapshot when an earlier
      // bootstrap attempt failed while the app was online.
      if (records.length || !(await getMeta<boolean>("snapshot-loaded"))) {
        const snapshot = await request("/sync/snapshot");
        await cacheApiResponse("/sync/snapshot", snapshot);
        signalSyncChange();
      }

      // A save can be queued while this flush is sending an earlier mutation. Loop
      // until both the outbox and any concurrent flush request have been drained.
      const remaining = await pendingMutations();
      if (flushRequested || remaining.length > 0) continue;
      completed = true;
      break;
    }
  } finally {
    flushing = false;
    const runAgain = completed && flushRequested;
    flushRequested = false;
    if (runAgain && !isOffline()) {
      void flushOutbox().catch((error: unknown) => console.error("Could not finish syncing newly queued changes.", error));
    }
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
  if (method === "GET" && path === "/bucket-list" && localStoreAvailable() && !isOffline()) {
    try { await flushOutbox(); } catch (error) { if (!(error instanceof NetworkError)) throw error; }
  }
  if (method !== "GET" && localStoreAvailable()) {
    const local = await localMutation(path, method, init.body);
    if (local.handled) {
      signalSyncChange();
      if (!isOffline()) {
        try {
        await flushOutbox();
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
    if (method === "GET" && path === "/auth/session" && (result as { authenticated?: boolean }).authenticated && localStoreAvailable()) {
      // Bootstrap the local task/note/project copy on the first successful online session.
      // Flush queued offline edits before replacing local entities with a server snapshot.
      if (!(await getMeta<boolean>("snapshot-loaded"))) {
        try {
          if ((await pendingMutations()).length > 0) await flushOutbox();
          if (!(await getMeta<boolean>("snapshot-loaded"))) {
            const snapshot = await request("/sync/snapshot");
            await cacheApiResponse("/sync/snapshot", snapshot);
          }
        } catch (error) {
          console.error("Could not bootstrap the offline snapshot. It will be retried next time.", error);
        }
      }
    }
    if (method === "POST" && path === "/auth/logout" && localStoreAvailable()) await clearLocalData();
    return result;
  } catch (error) {
    if (method === "POST" && path === "/auth/logout" && localStoreAvailable()) await clearLocalData();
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
interface DesktopStreamMessage {
  type: "response" | "chunk";
  status?: number;
  bytes?: number[];
}

async function streamDesktopChat(
  payload: { conversation_id?: string; message: string; retry?: boolean },
  onEvent: (event: ChatStreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const core = window.__TAURI__?.core;
  if (!core?.Channel || !core.invoke) throw new NetworkError("The Talorys desktop bridge is unavailable. Restart the desktop app.");
  if (signal.aborted) throw new DOMException("The chat request was aborted.", "AbortError");

  const token = await getMeta<string>("desktop-session-token");
  if (signal.aborted) throw new DOMException("The chat request was aborted.", "AbortError");
  const decoder = new TextDecoder();
  let status: number | undefined;
  let buffer = "";
  let errorBody = "";

  const emitFrame = (raw: string) => {
    const data = raw
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) return;
    try {
      onEvent(JSON.parse(data) as ChatStreamEvent);
    } catch {
      /* ignore malformed SSE frames */
    }
  };

  const drainFrames = (final = false) => {
    for (;;) {
      const boundary = /\r?\n\r?\n/.exec(buffer);
      if (!boundary || boundary.index === undefined) break;
      emitFrame(buffer.slice(0, boundary.index));
      buffer = buffer.slice(boundary.index + boundary[0].length);
    }
    if (final && buffer.trim()) {
      emitFrame(buffer);
      buffer = "";
    }
  };

  const channel = new core.Channel<DesktopStreamMessage>();
  channel.onmessage = (message) => {
    if (message.type === "response") {
      status = message.status;
      return;
    }
    const text = decoder.decode(new Uint8Array(message.bytes ?? []), { stream: true });
    if (status !== undefined && status >= 200 && status < 300) {
      if (!signal.aborted) {
        buffer += text;
        drainFrames();
      }
    } else {
      errorBody += text;
    }
  };

  const requestId = crypto.randomUUID();
  const cancelNativeRequest = () => {
    void core.invoke<void>("desktop_api_cancel_stream", { requestId }).catch((error: unknown) => {
      console.warn("Could not cancel the native Talorys chat request.", error);
    });
  };
  signal.addEventListener("abort", cancelNativeRequest, { once: true });

  try {
    await core.invoke<void>("desktop_api_stream", {
      path: "/api/chat",
      body: JSON.stringify(payload),
      token,
      requestId,
      onChunk: channel,
    });
  } catch (error) {
    if (!signal.aborted) throw new NetworkError(error instanceof Error ? error.message : String(error));
  } finally {
    signal.removeEventListener("abort", cancelNativeRequest);
  }

  if (signal.aborted) throw new DOMException("The chat request was aborted.", "AbortError");
  const tail = decoder.decode();
  if (status !== undefined && status >= 200 && status < 300) {
    buffer += tail;
    drainFrames(true);
    return;
  }
  errorBody += tail;
  const responseStatus = status ?? 502;
  const error = await toApiError(new Response(errorBody, { status: responseStatus }));
  if (responseStatus === 401) for (const fn of unauthorizedListeners) fn();
  throw error;
}

/**
 * POSTs a chat message and consumes the Server-Sent Events response incrementally.
 */
export async function streamChat(
  payload: { conversation_id?: string; message: string; retry?: boolean },
  onEvent: (event: ChatStreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  if (isDesktopRuntime()) return streamDesktopChat(payload, onEvent, signal);
  if (signal.aborted) throw new DOMException("The chat request was aborted.", "AbortError");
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
  const emitFrame = (raw: string) => {
    const data = raw
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) return;
    try {
      onEvent(JSON.parse(data) as ChatStreamEvent);
    } catch {
      /* ignore malformed SSE frames */
    }
  };
  for (;;) {
    const { value, done } = await reader.read().catch(rethrowNetworkFailure);
    if (done) break;
    buffer += value;
    for (;;) {
      const boundary = /\r?\n\r?\n/.exec(buffer);
      if (!boundary || boundary.index === undefined) break;
      emitFrame(buffer.slice(0, boundary.index));
      buffer = buffer.slice(boundary.index + boundary[0].length);
    }
  }
  if (buffer.trim()) emitFrame(buffer);
}