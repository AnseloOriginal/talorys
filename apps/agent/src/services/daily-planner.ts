import { getZonedParts, type DailyPlan, type DailyPlanOverflowItem, type DailyPlanItem, type Task } from "@talorys/shared";
import type { AIProvider } from "../ai/provider";
import type { Database } from "../db/database";
import { now } from "../db/database";
import type { AvailabilityService } from "./availability";
import type { ActivityRepository } from "../db/repositories/activity";
import type { MilestoneRepository } from "../db/repositories/milestones";
import type { ProjectRepository } from "../db/repositories/notes";
import type { TaskRepository } from "../db/repositories/tasks";
import type { SettingsService } from "./settings";
import type { UsageService, ActivityLog } from "./usage";

interface Candidate {
  task: Task;
  projectName: string | null;
  milestoneName: string | null;
  estimatedMinutes: number;
  estimateSource: DailyPlanItem["estimate_source"];
}

interface AISelection {
  task_ids: string[];
  rationale?: Array<{ task_id: string; reason: string }>;
}

function localDateValid(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.getUTCFullYear() === Number(match[1])
    && date.getUTCMonth() + 1 === Number(match[2])
    && date.getUTCDate() === Number(match[3]);
}

function timeToMinutes(value: string): number {
  const [hour, minute] = value.split(":").map(Number);
  return hour! * 60 + minute!;
}

function minutesToTime(value: number): string {
  const safe = Math.max(0, Math.min(1439, Math.round(value)));
  return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
}

function decodeAISelection(text: string): AISelection | null {
  const clean = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    const value = JSON.parse(clean) as Record<string, unknown>;
    if (!Array.isArray(value.task_ids)) return null;
    return {
      task_ids: value.task_ids.filter((id): id is string => typeof id === "string"),
      rationale: Array.isArray(value.rationale)
        ? value.rationale.flatMap((item) => {
            if (!item || typeof item !== "object") return [];
            const row = item as Record<string, unknown>;
            return typeof row.task_id === "string" && typeof row.reason === "string"
              ? [{ task_id: row.task_id, reason: row.reason.slice(0, 500) }]
              : [];
          })
        : [],
    };
  } catch {
    return null;
  }
}

function urgency(task: Task, date: string, timezone: string): number {
  const priority = { urgent: 1000, high: 650, medium: 300, low: 100 }[task.priority];
  const due = task.due_at ? (() => {
    const parts = getZonedParts(new Date(task.due_at), timezone);
    return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  })() : undefined;
  if (!due) return priority + (task.status === "in_progress" ? 30 : 0);
  const days = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000);
  const deadline = days < 0 ? 1500 + Math.min(500, Math.abs(days) * 80) : days === 0 ? 1200 : days <= 2 ? 800 : days <= 7 ? 450 : 0;
  return priority + deadline + (task.status === "in_progress" ? 40 : 0);
}

export class DailyPlanningService {
  constructor(
    private readonly db: Database,
    private readonly tasks: TaskRepository,
    private readonly projects: ProjectRepository,
    private readonly milestones: MilestoneRepository,
    private readonly availability: AvailabilityService,
    private readonly activityRecords: ActivityRepository,
    private readonly settings: SettingsService,
    private readonly usage: UsageService,
    private readonly activity: ActivityLog,
    private readonly getProvider: () => Promise<AIProvider | null>,
  ) {}

  get(date: string): DailyPlan | null {
    if (!localDateValid(date)) throw new Error("Use a real local date in YYYY-MM-DD format.");
    const row = this.db.one<{ plan_json: string }>(`SELECT plan_json FROM tal_daily_plans WHERE local_date = ?`, date);
    if (!row) return null;
    try { return JSON.parse(row.plan_json) as DailyPlan; } catch { return null; }
  }

  async generate(date: string, scheduled = false): Promise<DailyPlan> {
    if (!localDateValid(date)) throw new Error("Use a real local date in YYYY-MM-DD format.");
    const settings = this.settings.get();
    const effective = this.availability.effective(date);
    const totalWindowMinutes = effective.windows.reduce((sum, window) => sum + Math.max(0, timeToMinutes(window.end) - timeToMinutes(window.start)), 0);
    const capacity = Math.max(0, Math.min(effective.capacity_minutes, totalWindowMinutes));
    const allTasks = this.tasks.list({ status: "open", limit: 500 });
    const parents = new Set(allTasks.flatMap((task) => task.parent_task_id ? [task.parent_task_id] : []));
    const leaves = allTasks.filter((task) => !parents.has(task.id));
    const projects = this.projects.list();
    const projectNames = new Map(projects.map((project) => [project.id, project.name]));
    const milestoneRows = projects.flatMap((project) => this.milestones.list(project.id));
    const milestoneNames = new Map(milestoneRows.map((milestone) => [milestone.id, milestone.name]));
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const learned = this.activityRecords.durationEstimates(since);

    const candidates: Candidate[] = leaves.map((task) => {
      const observed = learned.get(task.id);
      const estimateSource: Candidate["estimateSource"] = task.estimated_minutes
        ? "task_estimate"
        : observed
          ? "observed_history"
          : "default";
      return {
        task,
        projectName: task.project_id ? projectNames.get(task.project_id) ?? null : null,
        milestoneName: task.milestone_id ? milestoneNames.get(task.milestone_id) ?? null : null,
        estimatedMinutes: task.estimated_minutes ?? observed?.minutes ?? 45,
        estimateSource,
      };
    }).sort((a, b) => urgency(b.task, date, settings.timezone) - urgency(a.task, date, settings.timezone));

    let ranked = candidates;
    let strategy: DailyPlan["strategy"] = "deterministic";
    let providerId: string | null = null;
    let modelId: string | null = null;
    const reasons = new Map<string, string>();

    let provider: AIProvider | null = null;
    if (candidates.length && capacity > 0) {
      try { provider = await this.getProvider(); } catch (error) {
        this.activity.record("planning.provider_unavailable", error instanceof Error ? error.message.slice(0, 200) : "Daily planning provider unavailable");
      }
    }
    if (provider && candidates.length && capacity > 0) {
      const reserved = scheduled
        ? this.usage.reserveScheduledAi(settings.limits)
        : this.usage.reserveAi(settings.limits);
      if (reserved) {
        const context = candidates.slice(0, 60).map((candidate) => ({
          id: candidate.task.id,
          title: candidate.task.title,
          description: candidate.task.description.slice(0, 240),
          status: candidate.task.status,
          priority: candidate.task.priority,
          due_date: candidate.task.due_at,
          project: candidate.projectName,
          milestone: candidate.milestoneName,
          estimated_minutes: candidate.estimatedMinutes,
          estimate_source: candidate.estimateSource,
        }));
        try {
          const result = await provider.generate({
            system: [
              "You are Talorys' daily work planner.",
              "Choose and order tasks that best advance the owner's active work for the supplied local date.",
              "Prioritize overdue and near-deadline work, stated task priority, in-progress continuity and meaningful progress across projects.",
              "Do not simply fill the day with easy tasks. Prefer a realistic mix and leave buffer for uncertainty.",
              "Never invent IDs, deadlines or tasks. Choose only from the supplied task IDs and stay within the available minute budget.",
              "Return JSON only: { \"task_ids\": [\"existing-id\", ...], \"rationale\": [{ \"task_id\": \"existing-id\", \"reason\": \"brief reason\" }] }.",
              "List each task at most once. Do not include tasks that cannot reasonably fit.",
            ].join("\n"),
            messages: [{
              role: "user",
              content: JSON.stringify({
                local_date: date,
                timezone: settings.timezone,
                effective_work_windows: effective.windows,
                available_minutes: capacity,
                planning_buffer_minutes: settings.workSchedule.planningBufferMinutes,
                tasks: context,
              }),
            }],
            maxOutputTokens: Math.min(settings.limits.maxOutputTokens, 1800),
            temperature: 0.15,
          });
          this.usage.record(result.usage);
          const selection = decodeAISelection(result.text);
          const byId = new Map(candidates.map((candidate) => [candidate.task.id, candidate]));
          const ids = [...new Set(selection?.task_ids ?? [])].filter((id) => byId.has(id));
          if (ids.length > 0) {
            ranked = ids.map((id) => byId.get(id)!);
            strategy = "ai";
            providerId = provider.id;
            modelId = provider.model;
            for (const item of selection?.rationale ?? []) reasons.set(item.task_id, item.reason);
          }
        } catch (error) {
          this.usage.increment({ ai_errors: 1 });
          this.activity.record("planning.ai_failed", error instanceof Error ? error.message.slice(0, 240) : "Daily plan inference failed");
        }
      }
    }

    const items: DailyPlanItem[] = [];
    const overflow: DailyPlanOverflowItem[] = [];
    let plannedMinutes = 0;
    const unselected = new Set(candidates.map((candidate) => candidate.task.id));
    const windows = effective.windows.map((window) => ({
      start: timeToMinutes(window.start),
      end: timeToMinutes(window.end),
      cursor: timeToMinutes(window.start),
    }));
    for (const candidate of ranked) {
      const task = candidate.task;
      const duration = candidate.estimatedMinutes;
      if (plannedMinutes + duration > capacity) {
        overflow.push({ task_id: task.id, title: task.title, estimated_minutes: duration, reason: "The remaining daily capacity is too small." });
        unselected.delete(task.id);
        continue;
      }
      let placed: { start: number; end: number } | null = null;
      for (const window of windows) {
        const start = Math.max(window.cursor, window.start);
        if (start + duration <= window.end) {
          placed = { start, end: start + duration };
          window.cursor = placed.end + settings.workSchedule.planningBufferMinutes;
          break;
        }
      }
      if (!placed) {
        overflow.push({ task_id: task.id, title: task.title, estimated_minutes: duration, reason: "No uninterrupted working window is long enough for this task." });
        unselected.delete(task.id);
        continue;
      }
      plannedMinutes += duration;
      unselected.delete(task.id);
      items.push({
        task_id: task.id,
        title: task.title,
        project_id: task.project_id,
        project_name: candidate.projectName,
        milestone_id: task.milestone_id ?? null,
        milestone_name: candidate.milestoneName,
        priority: task.priority,
        due_at: task.due_at,
        estimated_minutes: duration,
        estimate_source: candidate.estimateSource,
        rationale: reasons.get(task.id) ?? (strategy === "ai" ? "Selected by the AI daily planner." : "Selected by priority and deadline rules."),
        start_local: minutesToTime(placed.start),
        end_local: minutesToTime(placed.end),
      });
    }
    for (const id of unselected) {
      const candidate = candidates.find((item) => item.task.id === id)!;
      overflow.push({
        task_id: id,
        title: candidate.task.title,
        estimated_minutes: candidate.estimatedMinutes,
        reason: strategy === "ai" ? "Not selected for today's plan; it remains in your task list." : "Lower urgency than the tasks scheduled for this day.",
      });
    }
    const plan: DailyPlan = {
      date,
      timezone: settings.timezone,
      available_minutes: capacity,
      planned_minutes: plannedMinutes,
      items,
      overflow,
      strategy,
      provider: providerId,
      model: modelId,
      generated_at: now(),
    };
    this.db.run(
      `INSERT INTO tal_daily_plans (local_date, timezone, plan_json, provider, model, generated_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(local_date) DO UPDATE SET timezone = excluded.timezone, plan_json = excluded.plan_json,
         provider = excluded.provider, model = excluded.model, generated_at = excluded.generated_at, updated_at = excluded.updated_at`,
      date, plan.timezone, JSON.stringify(plan), providerId, modelId, plan.generated_at, plan.generated_at,
    );
    this.activity.record("planning.daily_plan_generated", `Generated ${date} plan: ${items.length} tasks, ${plannedMinutes} minutes (${strategy})`);
    return plan;
  }
}
