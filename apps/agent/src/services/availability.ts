import type { AvailabilityOverride, WorkSchedule } from "@talorys/shared";
import { availabilityOverrideSchema, WEEKDAYS, workScheduleSchema } from "@talorys/shared";
import { type Database, now } from "../db/database";
import { ValidationError } from "../api/errors";
import type { SettingsService } from "./settings";

interface OverrideRow {
  local_date: string;
  available_minutes: number | null;
  extra_minutes: number;
  blocked_windows: string;
  added_windows: string;
  note: string;
  updated_at: string;
}

function dateParts(localDate: string): { year: number; month: number; day: number; weekday: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate);
  if (!match) throw new ValidationError("Use a date in YYYY-MM-DD format.");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) {
    throw new ValidationError("That is not a valid calendar date.");
  }
  return { year, month, day, weekday: date.getUTCDay() };
}

const DAY_BY_INDEX = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

function parseJson<T>(value: string, fallback: T): T {
  try { return JSON.parse(value) as T; } catch { return fallback; }
}

function subtractWindows(
  windows: Array<{ start: string; end: string }>,
  blocked: Array<{ start: string; end: string }>,
): Array<{ start: string; end: string }> {
  let result = [...windows];
  for (const block of blocked) {
    const next: typeof result = [];
    for (const window of result) {
      if (block.end <= window.start || block.start >= window.end) {
        next.push(window);
        continue;
      }
      if (block.start > window.start) next.push({ start: window.start, end: block.start });
      if (block.end < window.end) next.push({ start: block.end, end: window.end });
    }
    result = next;
  }
  return result.filter((window) => window.end > window.start).sort((a, b) => a.start.localeCompare(b.start));
}

export interface EffectiveAvailability {
  date: string;
  weekday: (typeof WEEKDAYS)[number];
  windows: Array<{ start: string; end: string }>;
  capacity_minutes: number;
  note: string;
  is_overridden: boolean;
}

export class AvailabilityService {
  constructor(private readonly db: Database, private readonly settings: SettingsService) {}

  schedule(): WorkSchedule {
    return workScheduleSchema.parse(this.settings.get().workSchedule);
  }

  getOverride(localDate: string): AvailabilityOverride | null {
    dateParts(localDate);
    const row = this.db.one<OverrideRow>(`SELECT * FROM tal_availability_overrides WHERE local_date = ?`, localDate);
    if (!row) return null;
    return availabilityOverrideSchema.parse({
      date: row.local_date,
      available_minutes: row.available_minutes,
      extra_minutes: row.extra_minutes,
      blocked_windows: parseJson(row.blocked_windows, []),
      added_windows: parseJson(row.added_windows, []),
      note: row.note,
    });
  }

  listOverrides(from: string, to: string): AvailabilityOverride[] {
    dateParts(from);
    dateParts(to);
    if (to < from) throw new ValidationError("Override range end must not be before its start.");
    return this.db.all<OverrideRow>(
      `SELECT * FROM tal_availability_overrides WHERE local_date >= ? AND local_date <= ? ORDER BY local_date`,
      from, to,
    ).map((row) => ({
      date: row.local_date,
      available_minutes: row.available_minutes,
      extra_minutes: row.extra_minutes,
      blocked_windows: parseJson(row.blocked_windows, []),
      added_windows: parseJson(row.added_windows, []),
      note: row.note,
    }));
  }

  setOverride(localDate: string, input: Omit<AvailabilityOverride, "date">): AvailabilityOverride {
    dateParts(localDate);
    const parsed = availabilityOverrideSchema.parse({ ...input, date: localDate });
    this.db.run(
      `INSERT INTO tal_availability_overrides
        (local_date, available_minutes, extra_minutes, blocked_windows, added_windows, note, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(local_date) DO UPDATE SET available_minutes = excluded.available_minutes,
         extra_minutes = excluded.extra_minutes, blocked_windows = excluded.blocked_windows,
         added_windows = excluded.added_windows, note = excluded.note, updated_at = excluded.updated_at`,
      localDate,
      parsed.available_minutes ?? null,
      parsed.extra_minutes,
      JSON.stringify(parsed.blocked_windows),
      JSON.stringify(parsed.added_windows),
      parsed.note,
      now(),
    );
    return parsed;
  }

  clearOverride(localDate: string): void {
    dateParts(localDate);
    this.db.run(`DELETE FROM tal_availability_overrides WHERE local_date = ?`, localDate);
  }

  effective(localDate: string): EffectiveAvailability {
    const parts = dateParts(localDate);
    const schedule = this.schedule();
    const weekday = DAY_BY_INDEX[parts.weekday]!;
    const day = schedule.days[weekday];
    const override = this.getOverride(localDate);
    let windows = day.enabled ? [...day.windows] : [];
    if (override?.added_windows.length) windows.push(...override.added_windows);
    windows = subtractWindows(windows, [
      ...schedule.breaks.filter((item) => item.days.includes(weekday)).map(({ start, end }) => ({ start, end })),
      ...(override?.blocked_windows ?? []),
    ]);
    windows.sort((a, b) => a.start.localeCompare(b.start));
    const capacity = override?.available_minutes !== undefined && override.available_minutes !== null
      ? override.available_minutes
      : Math.max(0, schedule.dailyCapacityMinutes + (override?.extra_minutes ?? 0));
    return {
      date: localDate,
      weekday,
      windows: capacity === 0 ? [] : windows,
      capacity_minutes: capacity,
      note: override?.note ?? "",
      is_overridden: !!override,
    };
  }
}
