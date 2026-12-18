import { z } from "zod";
import { defineTool, ToolError } from "./registry";

const windowSchema = z.object({
  start: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  end: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
}).refine((window) => window.end > window.start, { message: "End time must be after start time." });

function todayInTimezone(timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export const availabilityTools = [
  defineTool({
    name: "override_daily_availability",
    description:
      "Apply a temporary availability change for ONE calendar date only. Use when the owner says they have extra time, less time, no time, or a temporary break today/tomorrow. Never change the recurring weekly schedule with this tool. Use exact minutes or clear local-time windows from the owner's message; do not invent a precise time.",
    permission: "write",
    maxCallsPerTurn: 1,
    input: z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Local date YYYY-MM-DD; default today in the owner's timezone"),
      available_minutes: z.number().int().min(0).max(1440).nullable().optional().describe("Replace the entire day's available work capacity; use 0 when the owner says no work/time that day"),
      extra_minutes: z.number().int().min(-1440).max(1440).optional().describe("Add or subtract time from the normal daily capacity, e.g. +120 for two extra hours"),
      blocked_windows: z.array(windowSchema).max(8).optional().describe("Local time windows that are unavailable on this date, e.g. 18:00-23:00 when the owner says they are unavailable in the evening"),
      added_windows: z.array(windowSchema).max(8).optional().describe("Extra available local time windows on this date"),
      note: z.string().max(300).optional().describe("Short explanation of the temporary change"),
    }),
    label: (input) => `Updating availability for ${input.date ?? "today"}`,
    execute: (input, ctx) => {
      const date = input.date ?? todayInTimezone(ctx.timezone);
      const existing = ctx.services.availability.getOverride(date);
      const mergedBlocked = [...(existing?.blocked_windows ?? []), ...(input.blocked_windows ?? [])];
      const mergedAdded = [...(existing?.added_windows ?? []), ...(input.added_windows ?? [])];
      const override = ctx.services.availability.setOverride(date, {
        available_minutes: input.available_minutes === undefined
          ? existing?.available_minutes ?? null
          : input.available_minutes,
        extra_minutes: (existing?.extra_minutes ?? 0) + (input.extra_minutes ?? 0),
        blocked_windows: [...new Map(mergedBlocked.map((window) => [`${window.start}-${window.end}`, window])).values()],
        added_windows: [...new Map(mergedAdded.map((window) => [`${window.start}-${window.end}`, window])).values()],
        note: input.note?.trim() || existing?.note || "",
      });
      const effective = ctx.services.availability.effective(date);
      return {
        updated: true,
        date,
        effective_availability: effective,
        note: "This override affects only the specified date. The recurring weekly schedule was not changed.",
      };
    },
  }),
];
