import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app";
import { body, query } from "../middleware";
import { ValidationError } from "../errors";

export const bucketListRoutes = new Hono<AppEnv>();
const actions = ["buy","do","sell","learn","visit","build","custom"] as const;
const statuses = ["not_started","in_progress","completed","dropped"] as const;
const createSchema = z.object({
  title: z.string().trim().min(1).max(200), action: z.enum(actions),
  custom_action: z.string().trim().max(60).nullable().optional(),
  next_step: z.string().max(1000).optional(), status: z.enum(statuses).optional(),
  target_date: z.string().max(40).nullable().optional(),
  estimated_cost: z.number().nonnegative().nullable().optional(),
  currency: z.string().trim().min(3).max(3).optional(),
  notes: z.string().max(10000).optional(),
});
const updateSchema = createSchema.partial();
bucketListRoutes.get("/bucket-list", (c) => {
  const q = query(c, z.object({ status: z.enum(["all", ...statuses, "converted"]).optional() }));
  return c.json({ items: c.env.agent.services.bucketList.list(q.status) });
});
bucketListRoutes.post("/bucket-list", async (c) => {
  const input = await body(c, createSchema);
  if (input.action === "custom" && !input.custom_action?.trim()) throw new ValidationError("Name your custom action.");
  return c.json({ item: c.env.agent.services.bucketList.create(input) }, 201);
});
bucketListRoutes.patch("/bucket-list/:id", async (c) => {
  const patch = await body(c, updateSchema);
  if (patch.action === "custom" && !patch.custom_action?.trim()) throw new ValidationError("Name your custom action.");
  return c.json({ item: c.env.agent.services.bucketList.update(c.req.param("id"), patch) });
});
bucketListRoutes.delete("/bucket-list/:id", (c) => {
  c.env.agent.services.bucketList.delete(c.req.param("id"));
  return c.json({ deleted: true });
});
bucketListRoutes.post("/bucket-list/:id/convert", (c) => {
  const s = c.env.agent.services;
  const item = s.bucketList.require(c.req.param("id"));
  if (item.converted_task_id) return c.json({ item, task: s.tasks.require(item.converted_task_id) });
  const task = s.tasks.create({ title: item.title, description: [item.next_step, item.notes].filter(Boolean).join("\n\n"), due_at: item.target_date });
  const updated = s.bucketList.markConverted(item.id, task.id);
  s.activity.record("bucket_list.converted", `Converted "${item.title}" into a task`);
  return c.json({ item: updated, task }, 201);
});
