import { dailyPlanDateSchema, dailyPlanFeedbackSchema, type WeekDay, weekPlanSchema } from "@talorys/shared";
import { Hono } from "hono";
import { z } from "zod";
import { daySlots, isPlanned, localDay, projectOf, projectOrder, readWeek } from "../../services/week";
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

plannerRoutes.get("/productivity/week", (c) => {
  const { settings, projects } = c.env.agent.services;
  return c.json({ week: readWeek(settings, projects) });
});

plannerRoutes.put("/productivity/week", async (c) => {
  const week = await body(c, weekPlanSchema);
  const { settings, db } = c.env.agent.services;
  settings.setJson("week_plan", week);
  // Saved plans may hold projects that are no longer scheduled. Yesterday covers every timezone.
  db.run("DELETE FROM tal_daily_plans WHERE local_date >= ?", new Date(Date.now() - 86_400_000).toISOString().slice(0, 10));
  return c.json({ week });
});

plannerRoutes.get("/productivity/week/day", (c) => {
  const { date } = query(c, dailyPlanDateSchema);
  const s = c.env.agent.services;
  const week = readWeek(s.settings, s.projects);
  const { weekday } = s.availability.effective(date);
  const { timezone, workSchedule } = s.settings.get();
  const closed = !workSchedule.days[weekday].enabled;
  const slots = closed ? new Map<string, never>() : daySlots(week, weekday);
  const open = s.tasks.list({ status: "open", limit: 500 });
  const byId = new Map(open.map((task) => [task.id, task]));
  const parents = new Set(open.map((task) => task.parent_task_id));
  const leaves = open.filter((task) => !parents.has(task.id));
  const order = projectOrder(s.milestones, [...slots.keys()], date, timezone);
  const names = new Map(s.projects.list().map((p) => [p.id, p.name]));
  const done = s.settings.getJson<Record<string, string[]>>("week_done")?.[date] ?? [];
  const overdue = (due: string | null) => !!due && localDay(due, timezone) < date;
  const day: WeekDay = {
    planned: isPlanned(week),
    closed,
    slots: [...slots].map(([id, role]) => {
      const tasks = leaves.filter((task) => projectOf(task, byId) === id).sort(order);
      const milestoneId = tasks.find((task) => task.milestone_id)?.milestone_id;
      return {
        project_id: id,
        name: names.get(id) ?? "",
        role,
        milestone: s.milestones.list(id).find((m) => m.id === milestoneId)?.name ?? null,
        tasks: tasks.slice(0, role === "core" ? 3 : 1).map((t) => ({ id: t.id, title: t.title, overdue: overdue(t.due_at) })),
        open_tasks: tasks.length,
        done: done.includes(id),
      };
    }),
    other_overdue: leaves.filter((t) => overdue(t.due_at) && !slots.has(projectOf(t, byId) ?? "")).slice(0, 10).map((t) => ({ id: t.id, title: t.title })),
  };
  return c.json({ day });
});

const doneSchema = dailyPlanDateSchema.extend({ project_id: z.string().min(1).max(100), done: z.boolean() });

plannerRoutes.put("/productivity/week/done", async (c) => {
  const input = await body(c, doneSchema);
  const { settings } = c.env.agent.services;
  const all = settings.getJson<Record<string, string[]>>("week_done") ?? {};
  const ids = new Set(all[input.date]);
  if (input.done) ids.add(input.project_id);
  else ids.delete(input.project_id);
  all[input.date] = [...ids];
  // Keep about two months of ticks.
  settings.setJson("week_done", Object.fromEntries(Object.entries(all).sort().slice(-60)));
  return c.json({ ok: true });
});
