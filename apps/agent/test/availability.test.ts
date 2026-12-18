import { describe, expect, it } from "vitest";
import { DEFAULT_WORK_SCHEDULE, dailyPlanDateSchema } from "@talorys/shared";
import { inAgent, loggedIn } from "./helpers";

describe("weekly availability and one-day overrides", () => {
  it("keeps recurring work hours separate from a date-only override", async () => {
    await inAgent((agent) => {
      const s = agent.services;
      const original = s.settings.get();
      const date = "2026-12-21"; // Monday
      try {
        s.settings.update({
          timezone: "Africa/Lagos",
          workSchedule: {
            ...DEFAULT_WORK_SCHEDULE,
            days: {
              ...DEFAULT_WORK_SCHEDULE.days,
              mon: { enabled: true, windows: [{ start: "09:00", end: "19:00" }] },
            },
            breaks: [{ days: ["mon"], start: "19:00", end: "20:00" }],
            dailyCapacityMinutes: 480,
          },
        });
        const before = s.availability.effective(date);
        expect(before.windows).toEqual([{ start: "09:00", end: "19:00" }]);
        expect(before.capacity_minutes).toBe(480);
        const override = s.availability.setOverride(date, {
          available_minutes: null,
          extra_minutes: 120,
          blocked_windows: [{ start: "16:00", end: "18:00" }],
          added_windows: [{ start: "20:00", end: "22:00" }],
          note: "Extra time after a busy afternoon",
        });
        expect(override.date).toBe(date);
        expect(s.availability.effective(date)).toMatchObject({
          capacity_minutes: 600,
          is_overridden: true,
          windows: [
            { start: "09:00", end: "16:00" },
            { start: "18:00", end: "19:00" },
            { start: "20:00", end: "22:00" },
          ],
          note: "Extra time after a busy afternoon",
        });
        expect(s.availability.effective("2026-12-22").windows).toEqual(DEFAULT_WORK_SCHEDULE.days.tue.windows);
        expect(s.availability.schedule().days.mon.windows).toEqual([{ start: "09:00", end: "19:00" }]);
        s.availability.clearOverride(date);
        expect(s.availability.effective(date).is_overridden).toBe(false);
      } finally {
        s.availability.clearOverride(date);
        s.settings.update({
          timezone: original.timezone,
          workSchedule: original.workSchedule,
        });
      }
    });
  });

  it("accepts ISO dates for daily plans and availability override ranges", async () => {
    expect(dailyPlanDateSchema.safeParse({ date: "2026-12-21" }).success).toBe(true);
    const c = await loggedIn();
    const response = await c.call("/api/availability/overrides?from=2026-12-21&to=2026-12-22");
    expect(response.status).toBe(200);
    expect(await response.json()).toHaveProperty("overrides");
  });

  it("rejects impossible dates and overlapping working windows", async () => {
    await inAgent((agent) => {
      expect(() => agent.services.availability.effective("2026-02-30")).toThrow(/valid calendar date/i);
      const current = agent.services.settings.get().workSchedule;
      const next = {
        ...current,
        days: {
          ...current.days,
          mon: { enabled: true, windows: [{ start: "09:00", end: "12:00" }, { start: "11:00", end: "13:00" }] },
        },
      };
      expect(() => agent.services.settings.update({ workSchedule: next })).toThrow();
    });
  });
});
