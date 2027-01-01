import { describe, expect, it } from "vitest";
import { claimsChange } from "../src/agent/runner";
import { inAgent } from "./helpers";
import { ALL_TOOLS, ToolExecutor } from "../src/tools";

describe("project and milestone tools", () => {
  it("builds a project, files tasks under a milestone and reads it back", async () => {
    await inAgent(async (agent) => {
      const ex = new ToolExecutor(ALL_TOOLS, { services: agent.services, timezone: "UTC", mode: "chat" }, { maxToolCalls: 20 });
      await ex.execute("create_project", { name: "Tools test" });
      await ex.execute("create_milestone", { project: "Tools test", name: "Beta" });
      await ex.execute("create_task", { title: "Ship it", project: "Tools test", milestone: "beta" });
      await ex.execute("update_milestone", { project: "Tools test", milestone: "Beta", status: "in_progress" });
      const out = JSON.stringify(await ex.execute("get_project", { project: "Tools test" }));
      expect(out).toContain("Ship it");
      expect(out).toContain("in_progress");
      // Moving a task out of the project drops its milestone instead of failing.
      await ex.execute("create_project", { name: "Other" });
      await ex.execute("update_task", { task: "Ship it", project: "Other" });
      expect(agent.services.tasks.resolve("Ship it")?.milestone_id ?? null).toBeNull();
    });
  });
});

describe("false success claims", () => {
  it("spots replies that say something changed", () => {
    for (const t of ["Done! I've updated it.", "I’ve removed the task."]) expect(claimsChange(t)).toBe(true);
    for (const t of ["I can update that for you.", "You have 5 projects."]) expect(claimsChange(t)).toBe(false);
  });
});
