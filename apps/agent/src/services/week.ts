import { getZonedParts, WEEKDAYS, type Task, type WeekPlan, type WeekSlot, weekPlanSchema } from "@talorys/shared";
import type { MilestoneRepository } from "../db/repositories/milestones";
import type { ProjectRepository } from "../db/repositories/notes";
import type { SettingsService } from "./settings";

export function readWeek(settings: SettingsService, projects: ProjectRepository): WeekPlan {
  const week = weekPlanSchema.safeParse(settings.getJson("week_plan")).data ?? {
    anchors: [],
    days: Object.fromEntries(WEEKDAYS.map((day) => [day, { core: null, extras: [] }])) as unknown as WeekPlan["days"],
  };
  // Forget projects that have since been deleted.
  const known = new Set(projects.list().map((project) => project.id));
  week.anchors = week.anchors.filter((id) => known.has(id));
  for (const day of WEEKDAYS) {
    const slot = week.days[day];
    if (slot.core && !known.has(slot.core)) slot.core = null;
    slot.extras = slot.extras.filter((id) => known.has(id));
  }
  return week;
}

/** False until something is placed on the board; the planner then behaves as it did before. */
export function isPlanned(week: WeekPlan): boolean {
  return week.anchors.length > 0 || WEEKDAYS.some((day) => week.days[day].core || week.days[day].extras.length);
}

export function daySlots(week: WeekPlan, day: (typeof WEEKDAYS)[number]): Map<string, WeekSlot["role"]> {
  const slot = week.days[day];
  const slots = new Map<string, WeekSlot["role"]>();
  if (slot.core) slots.set(slot.core, "core");
  for (const id of week.anchors) slots.set(id, "daily");
  for (const id of slot.extras) if (!slots.has(id)) slots.set(id, "extra");
  return slots;
}

/** Subtasks without their own project belong to their parent's. */
export function projectOf(task: Task, byId: Map<string, Task>): string | null {
  let current: Task | undefined = task;
  for (let depth = 0; current && depth < 20; depth++) {
    if (current.project_id) return current.project_id;
    current = current.parent_task_id ? byId.get(current.parent_task_id) : undefined;
  }
  return null;
}

export function localDay(iso: string, timezone: string): string {
  const p = getZonedParts(new Date(iso), timezone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Order inside a project: overdue, then the milestone in progress, then due date, then priority. */
export function projectOrder(milestones: MilestoneRepository, projectIds: string[], date: string, timezone: string) {
  const rank = new Map(projectIds.flatMap((id) => milestones.list(id)).map((m) => [m.id, m.status === "in_progress" ? 0 : m.status === "planned" ? 1 : 3]));
  const priority = { urgent: 0, high: 1, medium: 2, low: 3 };
  const key = (task: Task) => {
    const due = task.due_at ? localDay(task.due_at, timezone) : "9999";
    return [due < date ? 0 : 1, task.milestone_id ? rank.get(task.milestone_id) ?? 2 : 2, due, priority[task.priority]] as const;
  };
  return (a: Task, b: Task) => {
    const x = key(a);
    const y = key(b);
    return x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2]) || x[3] - y[3];
  };
}
