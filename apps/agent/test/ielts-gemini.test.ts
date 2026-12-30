import { afterEach, describe, expect, it, vi } from "vitest";
import { externalProvider } from "../src/ai/factory";
import { inAgent, loggedIn } from "./helpers";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("IELTS Coach with Gemini", () => {
  it("generates a reading set with a large budget and tolerates null fields", async () => {
    const test = {
      title: "Urban trees practice", instructions: ["Answer every question."],
      passage: "Trees cool cities.", audio_script: null, task_prompt: null, speaking_parts: null,
      questions: Array.from({ length: 10 }, (_, i) => ({
        id: `q${i + 1}`, prompt: "What do trees cool?", type: "short",
        options: null, answer: "cities", accepted: null, explanation: "The passage says so.",
      })),
    };
    const sent: Record<string, unknown>[] = [];
    const c = await loggedIn();
    await inAgent((agent) => {
      vi.spyOn(agent, "resolveAIProvider").mockResolvedValue(externalProvider("gemini", "gemini-4-hydrogen", "test-key"));
    });
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(test) } }] });
    }));
    const res = await c.call("/api/ielts/tests/generate", { method: "POST", body: { section: "reading" } });
    expect(res.status, await res.clone().text()).toBe(201);
    expect(sent[0]).toMatchObject({ model: "gemini-4-hydrogen", max_tokens: 8192, reasoning_effort: "low" });
  });
});
