import {
  activityAssignmentSchema,
  activityWatchIngestSchema,
  productivityReportQuerySchema,
} from "@talorys/shared";
import { Hono } from "hono";
import type { AppEnv } from "../app";
import { body, query } from "../middleware";

export const productivityRoutes = new Hono<AppEnv>();

/** Accept batches collected locally by the authenticated Tauri desktop client. */
productivityRoutes.post("/productivity/activity/ingest", async (c) => {
  const { events } = await body(c, activityWatchIngestSchema, 1_300_000);
  const s = c.env.agent.services;
  const result = s.activityRecords.ingest(events);
  if (result.inserted > 0) await c.env.agent.scheduleActivityCategorization();
  return c.json({ ...result, pending: s.activityRecords.countPending() }, 202);
});

productivityRoutes.get("/productivity/activity/unallocated", (c) => {
  const s = c.env.agent.services;
  return c.json({
    events: s.activityRecords.listUnallocated(250),
    pending: s.activityRecords.countPending(),
  });
});

productivityRoutes.patch("/productivity/activity/:id", async (c) => {
  const input = await body(c, activityAssignmentSchema);
  const event = c.env.agent.services.activityRecords.manualAssign(c.req.param("id"), input);
  c.env.agent.services.activity.record("activity.manually_assigned", `Manually assigned activity event ${event.id}`);
  return c.json({ event });
});

productivityRoutes.post("/productivity/activity/:id/ignore", (c) => {
  const s = c.env.agent.services;
  s.activityRecords.ignore(c.req.param("id"));
  s.activity.record("activity.ignored", `Ignored activity event ${c.req.param("id")}`);
  return c.json({ ignored: true });
});

productivityRoutes.post("/productivity/activity/categorize", async (c) => {
  const result = await c.env.agent.services.activityIntelligence.categorize("new_data");
  return c.json(result);
});

productivityRoutes.get("/productivity/report", (c) => {
  const range = query(c, productivityReportQuerySchema);
  const s = c.env.agent.services;
  const report = s.activityRecords.report(range.from, range.to, s.tasks.list({ status: "all", limit: 500 }));
  return c.json(report);
});
