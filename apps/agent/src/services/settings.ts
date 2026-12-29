import { AI_CAPABILITIES, AI_PROVIDERS, DEFAULT_AI_ROUTING, DEFAULT_LIMITS, DEFAULT_MODEL, DEFAULT_MEMORY_HISTORY, DEFAULT_WEB_SEARCH, DEFAULT_WORK_SCHEDULE, DEFAULT_ACTIVITY_WATCH, DEFAULT_WEEKLY_REPORT, type Settings, settingsSchema, settingsUpdateSchema } from "@talorys/shared";
import type { z } from "zod";
import { type Database, now } from "../db/database";
import { ValidationError } from "../api/errors";

export const DEFAULT_SETTINGS: Settings = {
  agentName: "Talorys",
  timezone: "UTC",
  theme: "system",
  language: "system",
  model: DEFAULT_MODEL,
  temperature: 0.4,
  limits: { ...DEFAULT_LIMITS },
  autoMemory: true,
  demoMode: false,
  memoryHistory: { ...DEFAULT_MEMORY_HISTORY },
  updateCheck: true,
  webSearch: { ...DEFAULT_WEB_SEARCH },
  aiRouting: DEFAULT_AI_ROUTING,
  workSchedule: DEFAULT_WORK_SCHEDULE,
  activityWatch: DEFAULT_ACTIVITY_WATCH,
  weeklyReport: DEFAULT_WEEKLY_REPORT,
};

const SETTINGS_KEY = "app.settings";

/** Application settings plus small internal key/value records, stored in tal_settings. */
export class SettingsService {
  constructor(
    private readonly db: Database,
    /** Installer-provided defaults (e.g. the owner's timezone), used until changed in Settings. */
    private readonly defaults: Partial<Settings> = {},
  ) {}

  get(): Settings {
    const stored = this.getJson<Partial<Settings>>(SETTINGS_KEY) ?? {};
    const merged = {
      ...DEFAULT_SETTINGS,
      ...this.defaults,
      ...stored,
      limits: { ...DEFAULT_SETTINGS.limits, ...(stored.limits ?? {}) },
      memoryHistory: { ...DEFAULT_SETTINGS.memoryHistory, ...(stored.memoryHistory ?? {}) },
      webSearch: { ...DEFAULT_SETTINGS.webSearch, ...(stored.webSearch ?? {}) },
      aiRouting: Object.fromEntries(AI_CAPABILITIES.map((capability) => {
        const oldRoute = stored.aiRouting?.[capability];
        // Older installations used one Workers AI model globally; preserve that model for every capability.
        return [capability, {
          ...DEFAULT_AI_ROUTING[capability],
          ...(stored.aiRouting ? (oldRoute ?? {}) : { model: stored.model ?? DEFAULT_MODEL }),
        }];
      })),
      workSchedule: stored.workSchedule ?? DEFAULT_WORK_SCHEDULE,
      activityWatch: { ...DEFAULT_ACTIVITY_WATCH, ...(stored.activityWatch ?? {}) },
      weeklyReport: { ...DEFAULT_WEEKLY_REPORT, ...(stored.weeklyReport ?? {}) },
    };
    const parsed = settingsSchema.safeParse(merged);
    if (parsed.success) return parsed.data;
    // Ignore invalid installer defaults rather than failing.
    const fallback = settingsSchema.safeParse({ ...merged, timezone: stored.timezone ?? DEFAULT_SETTINGS.timezone, agentName: stored.agentName ?? DEFAULT_SETTINGS.agentName });
    return fallback.success ? fallback.data : DEFAULT_SETTINGS;
  }

  update(patch: z.input<typeof settingsUpdateSchema>): Settings {
    const parsedPatch = settingsUpdateSchema.safeParse(patch);
    if (!parsedPatch.success) throw ValidationError.fromZod(parsedPatch.error);
    const current = this.get();
    // The general Workers AI model also drives every route that was still following it.
    // Routes given their own model or provider keep it.
    const { model } = parsedPatch.data;
    const followsGeneralModel = (route: Settings["aiRouting"]["chat"]) =>
      route.provider === "workers-ai" && (route.model === current.model || route.model === DEFAULT_MODEL);
    const next = {
      ...current,
      ...stripUndefined(parsedPatch.data),
      limits: { ...current.limits, ...stripUndefined(parsedPatch.data.limits ?? {}) },
      memoryHistory: { ...current.memoryHistory, ...stripUndefined(parsedPatch.data.memoryHistory ?? {}) },
      webSearch: { ...current.webSearch, ...stripUndefined(parsedPatch.data.webSearch ?? {}) },
      activityWatch: { ...current.activityWatch, ...stripUndefined(parsedPatch.data.activityWatch ?? {}) },
      weeklyReport: { ...current.weeklyReport, ...stripUndefined(parsedPatch.data.weeklyReport ?? {}) },
      aiRouting: Object.fromEntries(AI_CAPABILITIES.map((capability) => [
        capability,
        {
          ...current.aiRouting[capability],
          ...(model && model !== current.model && followsGeneralModel(current.aiRouting[capability]) ? { model } : {}),
          ...stripUndefined(parsedPatch.data.aiRouting?.[capability] ?? {}),
        },
      ])),
    };
    const parsed = settingsSchema.safeParse(next);
    if (!parsed.success) throw ValidationError.fromZod(parsed.error);
    // Only routes being changed are checked, so settings saved earlier still load and save.
    for (const capability of AI_CAPABILITIES) {
      if (!parsedPatch.data.aiRouting?.[capability]) continue;
      const route = parsed.data.aiRouting[capability];
      for (const { provider, model } of [route, ...route.fallback]) {
        if (provider !== "workers-ai" && model.startsWith("@cf/")) {
          throw new ValidationError(`“${model}” is a Workers AI model. Enter a ${AI_PROVIDERS[provider].label} model ID.`);
        }
      }
    }
    this.setJson(SETTINGS_KEY, parsed.data);
    return parsed.data;
  }

  /** Raw stored overrides (used for export). */
  raw(): Partial<Settings> {
    return this.getJson<Partial<Settings>>(SETTINGS_KEY) ?? {};
  }

  getJson<T>(key: string): T | null {
    const row = this.db.one<{ value: string }>(`SELECT value FROM tal_settings WHERE key = ?`, key);
    if (!row) return null;
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return null;
    }
  }

  setJson(key: string, value: unknown): void {
    this.db.run(
      `INSERT INTO tal_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      key, JSON.stringify(value), now(),
    );
  }

  delete(key: string): void {
    this.db.run(`DELETE FROM tal_settings WHERE key = ?`, key);
  }
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}
