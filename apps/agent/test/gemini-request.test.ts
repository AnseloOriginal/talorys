import { afterEach, describe, expect, it, vi } from "vitest";
import { externalProvider } from "../src/ai/factory";

afterEach(() => vi.unstubAllGlobals());

async function sentBody(id: "gemini" | "groq") {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ choices: [{ finish_reason: "stop", message: { content: "{}" } }] }));
  vi.stubGlobal("fetch", fetchMock);
  await externalProvider(id, "model", "test-key").generate({
    system: "s", messages: [{ role: "user", content: "u" }],
    maxOutputTokens: 1024, temperature: 0, responseFormat: "json_object",
  });
  return JSON.parse(String(fetchMock.mock.calls[0]![1].body)) as Record<string, unknown>;
}

describe("Gemini requests", () => {
  it("leaves room for thinking and uses low effort for JSON", async () => {
    const body = await sentBody("gemini");
    expect(body).toMatchObject({ max_tokens: 8192, reasoning_effort: "low" });
    expect(body).not.toHaveProperty("temperature");
  });
  it("does not change other providers", async () => {
    const body = await sentBody("groq");
    expect(body).toMatchObject({ max_tokens: 1024, temperature: 0 });
    expect(body).not.toHaveProperty("reasoning_effort");
  });
});
