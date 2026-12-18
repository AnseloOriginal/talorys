import {
  availabilityOverrideUpdateSchema,
  settingsUpdateSchema,
  workScheduleSchema,
} from "@talorys/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app";
import { body, query } from "../middleware";

export const availabilityRoutes = new Hono<AppEnv>();

availabilityRoutes.get("/availability", (c) => {
  const s = c.env.agent.services;
  return c.json({ schedule: s.availability.schedule(), timezone: s.settings.get().timezone });
});

availabilityRoutes.patch("/availability", async (c) => {
  const { schedule } = await body(c, z.object({ schedule: workScheduleSchema }));
  const s = c.env.agent.services;
  const settings = s.settings.update({ workSchedule: schedule });
  s.activity.record("availability.schedule_updated", "Updated the recurring weekly work schedule");
  return c.json({ schedule: settings.workSchedule });
});

availabilityRoutes.get("/availability/overrides", (c) => {
  const range = query(c, z.object({
    from: z.string().regex(/^\\d{4}-\\d{2}-\\d{2}$/),
    to: z.string().regex(/^\\d{4}-\\d{2}-\\d{2}$/),
  }));
  return c.json({ overrides: c.env.agent.services.availability.listOverrides(range.from, range.to) });
});

availabilityRoutes.get("/availability/overrides/:date", (c) => {
  const date = c.req.param("date");
  return c.json({
    override: c.env.agent.services.availability.getOverride(date),
    effective: c.env.agent.services.availability.effective(date),
  });
});

availabilityRoutes.put("/availability/overrides/:date", async (c) => {
  const input = await body(c, availabilityOverrideUpdateSchema);
  const s = c.env.agent.services;
  const override = s.availability.setOverride(c.req.param("date"), input);
  s.activity.record("availability.day_override", `Applied a one-day availability override for ${override.date}`);
  return c.json({ override, effective: s.availability.effective(override.date) });
});

availabilityRoutes.delete("/availability/overrides/:date", (c) => {
  const date = c.req.param("date");
  c.env.agent.services.availability.clearOverride(date);
  c.env.agent.services.activity.record("availability.override_cleared", `Cleared one-day availability override for ${date}`);
  return c.json({ cleared: true });
});
