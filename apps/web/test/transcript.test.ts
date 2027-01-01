import { describe, expect, it } from "vitest";
import { formatTranscript } from "../src/lib/transcript";

describe("formatTranscript", () => {
  it("includes messages, tool arguments, results and errors", () => {
    const text = formatTranscript("Debug", [
      { role: "user", content: "Add a task", tools: [], status: "complete", error: null },
      {
        role: "assistant",
        content: "Done.",
        status: "error",
        error: "Model timed out",
        tools: [{ id: "1", name: "create_task", label: "Create task", status: "error", input: '{"title":"x"}', error: "Invalid input" }],
      },
    ]);
    for (const part of ["# Debug", "Add a task", "create_task (error)", 'Arguments: {"title":"x"}', "Error: Invalid input", "Message error: Model timed out"]) {
      expect(text).toContain(part);
    }
  });
});
