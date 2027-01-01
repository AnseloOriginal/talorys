import { dailyPlanDateSchema, dailyPlanFeedbackSchema, WEEKDAYS, type WeekPlan, weekPlanSchema } from "@talorys/shared";
import { Hono } from "hono";
import type { AppEnv } from "../app";
import { body, query } from "../middleware";

export const plannerRoutes = new Hono<AppEnv>();

plannerRoutes.get("/productivity/plan", (c) => {
  const { date } = query(c, dailyPlanDateSchema);
  const service = c.env.agent.services.dailyPlanner;
  const plan = service.get(date);
  if (plan) plan.feedback = service.feedback(date);
  return c.json({ plan });
});

plannerRoutes.post("/productivity/plan/generate", async (c) => {
  const { date } = await body(c, dailyPlanDateSchema);
  const plan = await c.env.agent.services.dailyPlanner.generate(date);
  return c.json({ plan });
});

plannerRoutes.post("/productivity/plan/feedback", async (c) => {
  const input = await body(c, dailyPlanFeedbackSchema);
  const feedback = c.env.agent.services.dailyPlanner.recordFeedback(input.date, input.task_id, input.outcome);
  return c.json({ feedback });
});

const emptyWeek = (): WeekPlan => ({
  anchors: [],
  days: Object.fromEntries(WEEKDAYS.map((day) => [day, { core: null, extras: [] }])) as unknown as WeekPlan["days"],
});

plannerRoutes.get("/productivity/week", (c) => {
  const { settings, projects } = c.env.agent.services;
  const week = weekPlanSchema.safeParse(settings.getJson("week_plan")).data ?? emptyWeek();
  // Forget projects that have since been deleted.
  const known = new Set(projects.list().map((project) => project.id));
  week.anchors = week.anchors.filter((id) => known.has(id));
  for (const day of WEEKDAYS) {
    const slot = week.days[day];
    if (slot.core && !known.has(slot.core)) slot.core = null;
    slot.extras = slot.extras.filter((id) => known.has(id));
  }
  return c.json({ week });
});

plannerRoutes.put("/productivity/week", async (c) => {
  const week = await body(c, weekPlanSchema);
  c.env.agent.services.settings.setJson("week_plan", week);
  return c.json({ week });
});
