import { describe, expect, it } from "vitest";
import { DEFAULT_WORK_SCHEDULE, WEEKDAYS, type WeekPlan } from "@talorys/shared";
import { inAgent } from "./helpers";

describe("week plan", () => {
  it("limits the daily plan to that day's projects, daily project first", async () => {
    await inAgent(async (agent) => {
      const s = agent.services;
      const original = s.settings.get();
      const [core, daily, other] = ["Core", "Daily", "Other"].map((name) => s.projects.create({ name: `${name} ${crypto.randomUUID()}` }));
      const ids = [core, daily, other].map((p) => s.tasks.create({ title: `Task for ${p!.name}`, project_id: p!.id, estimated_minutes: 30 }).id);
      const date = "2026-12-21";
      const days = Object.fromEntries(WEEKDAYS.map((d) => [d, { core: d === "mon" ? core!.id : null, extras: [] }])) as unknown as WeekPlan["days"];
      try {
        s.settings.update({ timezone: "UTC", workSchedule: DEFAULT_WORK_SCHEDULE });
        s.settings.setJson("week_plan", { anchors: [daily!.id], days });
        const plan = await s.dailyPlanner.generate(date);
        expect(plan.items.map((item) => item.task_id)).toEqual([ids[1], ids[0]]);
      } finally {
        s.settings.delete("week_plan");
        s.db.run("DELETE FROM tal_daily_plans WHERE local_date = ?", date);
        for (const p of [core, daily, other]) {
          s.db.run("DELETE FROM tal_tasks WHERE project_id = ?", p!.id);
          s.projects.delete(p!.id);
        }
        s.settings.update({ timezone: original.timezone, workSchedule: original.workSchedule });
      }
    });
  });
});
