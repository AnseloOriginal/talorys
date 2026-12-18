import { dailyPlanDateSchema, dailyPlanFeedbackSchema } from "@talorys/shared";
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
