import { ProviderRequestError } from "./provider";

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
export { errorText };

/** `Retry-After` in milliseconds, from either seconds or an HTTP date. */
function retryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const ms = /^\d+(\.\d+)?$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

export async function postJson(
  providerId: string,
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json", accept: body.stream === true ? "text/event-stream" : "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ProviderRequestError(error instanceof Error ? error.message : "Could not reach the AI provider.", 0, providerId);
  }
  if (!response.ok) {
    let detail = response.statusText;
    try { detail = errorText(await response.json(), response.statusText); } catch { /* keep the status text */ }
    throw new ProviderRequestError(
      `${providerId} returned HTTP ${response.status}: ${detail}`,
      response.status,
      providerId,
      undefined,
      retryAfterMs(response.headers.get("retry-after")),
    );
  }
  return response;
}
