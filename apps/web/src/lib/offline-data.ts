import {
  noteCreateSchema,
  noteUpdateSchema,
  milestoneCreateSchema,
  milestoneUpdateSchema,
  projectCreateSchema,
  projectUpdateSchema,
  taskCreateSchema,
  taskUpdateSchema,
  getZonedParts,
  zonedTimeToUtc,
  type Milestone,
  type Note,
  type Project,
  type Settings,
  type Task,
  type TaskCategory,
  type TodayOverview,
} from "@talorys/shared";
import {
  cacheResponse,
  getMeta,
  getEntity,
  hasEntityState,
  listEntities,
  queueEntityMutation,
  readCachedResponse,
  setMeta,
  storeEntities,
  type Entity,
  type EntityValue,
} from "./local-store";

const cacheExcluded = [
  /^\/auth(?:\/|$)/,
  /^\/remote(?:\/|$)/,
  /^\/mcp(?:\/|$)/,
  /^\/push(?:\/|$)/,
];

export class OfflineNotFoundError extends Error {
  constructor() {
    super("This item is not available in the local copy.");
  }
}

export function canCachePath(path: string): boolean {
  return !cacheExcluded.some((pattern) => pattern.test(path));
}

function isOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine;
}

function priorities(task: Task): number {
  return { urgent: 0, high: 1, medium: 2, low: 3 }[task.priority];
}

function sortTasks(tasks: Task[]): Task[] {
  return tasks.sort((a, b) => {
    if (a.due_at === null && b.due_at !== null) return 1;
    if (a.due_at !== null && b.due_at === null) return -1;
    return (a.due_at ?? "").localeCompare(b.due_at ?? "") || priorities(a) - priorities(b) || a.created_at.localeCompare(b.created_at);
  });
}

async function dayBounds(): Promise<{ now: number; nextDay: number }> {
  const now = new Date();
  const settings = await readCachedResponse<Settings>("/settings");
  let timeZone = settings?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    new Intl.DateTimeFormat("en", { timeZone });
  } catch {
    timeZone = "UTC";
  }
  const parts = getZonedParts(now, timeZone);
  const next = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
  return {
    now: now.getTime(),
    nextDay: zonedTimeToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, 0, timeZone).getTime(),
  };
}

async function filteredTasks(path: string, all: Task[]): Promise<unknown> {
  const url = new URL(path, "https://local.invalid");
  const bounds = await dayBounds();
  if (url.pathname === "/tasks/categories") {
    const category = (url.searchParams.get("category") ?? "open") as TaskCategory;
    const projectId = url.searchParams.get("project_id");
    const milestoneId = url.searchParams.get("milestone_id");
    const now = bounds.now;
    const nextDay = bounds.nextDay;
    const scoped = all.filter((task) => (!projectId || task.project_id === projectId) && (!milestoneId || task.milestone_id === milestoneId));
    // Keep the local category rules aligned with Today: the dated buckets are disjoint,
    // while All Open intentionally includes every unfinished task (including today's).
    const categoryTasks = scoped.filter((task) =>
      category === "open"
        ? task.status !== "done"
        : taskCategory(task, now, nextDay) === category,
    );
    const counts: Record<TaskCategory, number> = {
      open: scoped.filter((task) => task.status !== "done").length,
      completed: scoped.filter((task) => taskCategory(task, now, nextDay) === "completed").length,
      overdue: scoped.filter((task) => taskCategory(task, now, nextDay) === "overdue").length,
      today: scoped.filter((task) => taskCategory(task, now, nextDay) === "today").length,
      upcoming: scoped.filter((task) => taskCategory(task, now, nextDay) === "upcoming").length,
      unscheduled: scoped.filter((task) => taskCategory(task, now, nextDay) === "unscheduled").length,
    };
    const limit = Number(url.searchParams.get("limit") ?? 200);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    return { tasks: sortTasks(categoryTasks).slice(offset, offset + limit), counts };
  }

  const query = url.searchParams.get("q")?.toLocaleLowerCase();
  const projectId = url.searchParams.get("project_id");
  const milestoneId = url.searchParams.get("milestone_id");
  const parentTaskId = url.searchParams.has("parent_task_id") ? url.searchParams.get("parent_task_id") : undefined;
  const status = url.searchParams.get("status") ?? "all";
  const view = url.searchParams.get("view") ?? "all";
  let tasks = all.filter((task) => {
    if (projectId && task.project_id !== projectId) return false;
    if (milestoneId && task.milestone_id !== milestoneId) return false;
    if (parentTaskId !== undefined && (task.parent_task_id ?? null) !== parentTaskId) return false;
    if (status === "open" && task.status === "done") return false;
    if (status !== "all" && status !== "open" && task.status !== status) return false;
    if (query && !`${task.title}\n${task.description}`.toLocaleLowerCase().includes(query)) return false;
    const due = task.due_at ? Date.parse(task.due_at) : null;
    if (view === "completed") return task.status === "done";
    if (view === "overdue") return task.status !== "done" && due !== null && due < bounds.now;
    if (view === "today") return task.status !== "done" && ((due !== null && due < bounds.nextDay) || (due === null && task.status === "in_progress"));
    if (view === "upcoming") return task.status !== "done" && ((due !== null && due >= bounds.nextDay) || (due === null && task.status !== "in_progress"));
    return true;
  });
  tasks = sortTasks(tasks);
  const limit = Number(url.searchParams.get("limit") ?? 200);
  return { tasks: tasks.slice(0, limit), today: { start: "", end: "" } };
}

function taskCategory(task: Task, now: number, nextDay: number): TaskCategory {
  if (task.status === "done") return "completed";
  if (!task.due_at) return task.status === "in_progress" ? "today" : "unscheduled";
  const due = Date.parse(task.due_at);
  if (due < now) return "overdue";
  if (due < nextDay) return "today";
  return "upcoming";
}

async function localToday(all: Task[]): Promise<TodayOverview | undefined> {
  const cached = await readCachedResponse<TodayOverview>("/today");
  const snapshotLoaded = (await getMeta<boolean>("snapshot-loaded")) === true;
  const hasLocalTasks = await hasEntityState("task");
  const localProjects = await listEntities<Project>("project");
  const hasLocalProjects = await hasEntityState("project");
  if (!snapshotLoaded && !hasLocalTasks && !hasLocalProjects) return cached;

  const projectRecords = hasLocalProjects || snapshotLoaded ? localProjects : cached?.projects ?? [];
  const { now, nextDay } = await dayBounds();
  const settings = await readCachedResponse<Settings>("/settings");
  let timezone = settings?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
  } catch {
    timezone = "UTC";
  }
  const dateParts = getZonedParts(new Date(now), timezone);
  const localDate = `${dateParts.year}-${String(dateParts.month).padStart(2, "0")}-${String(dateParts.day).padStart(2, "0")}`;

  const open = all.filter((task) => task.status !== "done");
  const overdue = open.filter((task) => taskCategory(task, now, nextDay) === "overdue");
  const today = open.filter((task) => taskCategory(task, now, nextDay) === "today");
  const upcoming = open.filter((task) => taskCategory(task, now, nextDay) === "upcoming");
  const focus = [...open]
    .sort((a, b) => {
      const bucket = (task: Task) => {
        const category = taskCategory(task, now, nextDay);
        return category === "overdue" ? 0 : category === "today" ? 1 : category === "upcoming" ? 2 : 3;
      };
      return bucket(a) - bucket(b) || priorities(a) - priorities(b) || (a.due_at ?? "").localeCompare(b.due_at ?? "") ||
        Number(b.status === "in_progress") - Number(a.status === "in_progress") || a.created_at.localeCompare(b.created_at);
    })
    .slice(0, 3);
  const projects = projectRecords.map((project) => {
    const projectTasks = open.filter((task) => task.project_id === project.id);
    const projectOverdue = projectTasks.filter((task) => taskCategory(task, now, nextDay) === "overdue");
    const dueSoon = projectTasks.filter((task) => task.due_at !== null && Date.parse(task.due_at) < nextDay + 7 * 86_400_000);
    const nextDue = projectTasks.map((task) => task.due_at).filter((value): value is string => value !== null).sort()[0] ?? null;
    return {
      ...project,
      open_tasks: projectTasks.length,
      overdue_tasks: projectOverdue.length,
      due_soon_tasks: dueSoon.length,
      next_due_at: nextDue,
      last_activity_at: project.updated_at,
    };
  });
  const counts = { open: open.length, overdue: overdue.length, today: today.length, upcoming: upcoming.length };
  const approaching = projects.find((project) => project.due_soon_tasks > 0 || project.overdue_tasks > 0);
  const active = projects.find((project) => project.open_tasks > 0);
  const suggestion = counts.overdue > 0
    ? { kind: "review_overdue" as const, count: counts.overdue }
    : approaching
      ? { kind: "plan_project" as const, project_id: approaching.id, project_name: approaching.name, count: approaching.due_soon_tasks + approaching.overdue_tasks }
      : active
        ? { kind: "review_project" as const, project_id: active.id, project_name: active.name, count: active.open_tasks }
        : counts.open === 0
          ? { kind: "create_first_task" as const }
          : null;

  return {
    generated_at: new Date().toISOString(),
    timezone,
    local_date: localDate,
    counts,
    focus,
    tasks: {
      overdue: sortTasks(overdue).slice(0, 5),
      today: sortTasks(today).slice(0, 8),
      upcoming: sortTasks(upcoming).slice(0, 5),
    },
    projects,
    automations: cached?.automations ?? [],
    suggestion,
    ...(cached?.events ? { events: cached.events } : {}),
  };
}

async function localEntityRead<T>(path: string): Promise<T | undefined> {
  const url = new URL(path, "https://local.invalid");
  const parts = url.pathname.split("/").filter(Boolean);
  const [collection, id] = parts;
  if (collection === "bucket-list") {
    const pending = await getMeta<{ item: Record<string, unknown> }[]>("bucket-list-outbox") ?? [];
    const cached = await readCachedResponse<{ items?: Record<string, unknown>[] }>("/bucket-list");
    if (pending.length || cached) return { items: [...pending.map((entry) => entry.item), ...(cached?.items ?? [])] } as T;
    return undefined;
  }
  if (collection === "tasks") {
    const all = await listEntities<Task>("task");
    const snapshotLoaded = (await getMeta<boolean>("snapshot-loaded")) === true;
    const hasState = (await hasEntityState("task")) || snapshotLoaded;
    if (!hasState) return undefined;
    if (id && id !== "categories") {
      const task = await getEntity<Task>("task", decodeURIComponent(id));
      if (!task && snapshotLoaded) throw new OfflineNotFoundError();
      return (task ? { task } : undefined) as T | undefined;
    }
    return await filteredTasks(path, all) as T;
  }
  if (collection === "notes") {
    const snapshotLoaded = (await getMeta<boolean>("snapshot-loaded")) === true;
    if (id) {
      const note = await getEntity<Note>("note", decodeURIComponent(id));
      if (!note && snapshotLoaded) throw new OfflineNotFoundError();
      return (note ? { note } : undefined) as T | undefined;
    }
    if (!(await hasEntityState("note")) && !snapshotLoaded) return undefined;
    const query = url.searchParams.get("q")?.toLocaleLowerCase();
    const projectId = url.searchParams.get("project_id");
    const notes = (await listEntities<Note>("note"))
      .filter((note) => (!projectId || note.project_id === projectId) && (!query || `${note.title}\n${note.content}`.toLocaleLowerCase().includes(query)))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return { notes } as T;
  }
  if (collection === "projects") {
    const projects = await listEntities<Project>("project");
    const snapshotLoaded = (await getMeta<boolean>("snapshot-loaded")) === true;
    if (!(await hasEntityState("project")) && !snapshotLoaded) return undefined;
    if (id) {
      const project = projects.find((item) => item.id === decodeURIComponent(id));
      if (!project) {
        if (snapshotLoaded) throw new OfflineNotFoundError();
        return undefined;
      }
      const tasks = await listEntities<Task>("task");
      return {
        project,
        task_counts: {
          open: tasks.filter((task) => task.project_id === project.id && task.status !== "done").length,
          completed: tasks.filter((task) => task.project_id === project.id && task.status === "done").length,
        },
      } as T;
    }
    return { projects: projects.sort((a, b) => Number(a.status === "archived") - Number(b.status === "archived") || b.updated_at.localeCompare(a.updated_at)) } as T;
  }
  if (collection === "milestones") {
    const milestones = await listEntities<Milestone>("milestone");
    const snapshotLoaded = (await getMeta<boolean>("snapshot-loaded")) === true;
    if (id) {
      const milestone = milestones.find((item) => item.id === decodeURIComponent(id));
      if (!milestone && snapshotLoaded) throw new OfflineNotFoundError();
      return (milestone ? { milestone } : undefined) as T | undefined;
    }
  }
  if (collection === "projects" && parts[3] === "milestones" && id) {
    const milestones = (await listEntities<Milestone>("milestone")).filter((milestone) => milestone.project_id === decodeURIComponent(id));
    const snapshotLoaded = (await getMeta<boolean>("snapshot-loaded")) === true;
    if (!(await hasEntityState("milestone")) && !snapshotLoaded) return undefined;
    return { milestones } as T;
  }
  if (url.pathname === "/today") return (await localToday(await listEntities<Task>("task"))) as T | undefined;
  return undefined;
}

export async function offlineRead<T>(path: string): Promise<T | undefined> {
  const localEntity = await localEntityRead<T>(path);
  if (localEntity !== undefined) return localEntity;
  return readCachedResponse<T>(path);
}

export async function cacheApiResponse(path: string, value: unknown): Promise<void> {
  if (!canCachePath(path)) return;
  await cacheResponse(path, value);
  if (path === "/sync/snapshot" && value && typeof value === "object") {
    const snapshot = value as { tasks?: Task[]; notes?: Note[]; projects?: Project[]; milestones?: Milestone[] };
    if (snapshot.tasks) await storeEntities("task", snapshot.tasks, true);
    if (snapshot.notes) await storeEntities("note", snapshot.notes, true);
    if (snapshot.projects) await storeEntities("project", snapshot.projects, true);
    if (snapshot.milestones) await storeEntities("milestone", snapshot.milestones, true);
    await setMeta("snapshot-loaded", true);
    return;
  }
  const url = new URL(path, "https://local.invalid");
  const parts = url.pathname.split("/").filter(Boolean);
  const collection = parts[0];
  if (collection === "tasks" && value && typeof value === "object") {
    const body = value as { task?: Task; tasks?: Task[] };
    const records = body.task ? [body.task] : body.tasks;
    if (records) await storeEntities("task", records);
  } else if (collection === "notes" && value && typeof value === "object") {
    const body = value as { note?: Note; notes?: Note[] };
    const records = body.note ? [body.note] : body.notes;
    if (records) await storeEntities("note", records);
  } else if (collection === "projects" && url.pathname.includes("/milestones") && value && typeof value === "object") {
    const body = value as { milestone?: Milestone; milestones?: Milestone[] };
    const records = body.milestone ? [body.milestone] : body.milestones;
    if (records) await storeEntities("milestone", records);
  } else if (collection === "milestones" && value && typeof value === "object") {
    const body = value as { milestone?: Milestone };
    if (body.milestone) await storeEntities("milestone", [body.milestone]);
  } else if (collection === "projects" && value && typeof value === "object") {
    const body = value as { project?: Project; projects?: Project[] };
    const records = body.project ? [body.project] : body.projects;
    if (records) await storeEntities("project", records);
  }
}

export async function localMutation(
  path: string,
  method: string,
  body: unknown,
): Promise<{ handled: true; value: unknown; mutationIds: string[] } | { handled: false }> {
  const url = new URL(path, "https://local.invalid");
  const [, collection, rawId] = url.pathname.split("/");
  if (collection === "bucket-list" && url.pathname === "/bucket-list" && method === "POST") {
    const input = (body ?? {}) as Record<string, unknown>;
    const title = typeof input.title === "string" ? input.title.trim() : "";
    const action = typeof input.action === "string" ? input.action : "do";
    if (!title) throw new Error("Give this bucket list item a title.");
    if (action === "custom" && !(typeof input.custom_action === "string" && input.custom_action.trim())) throw new Error("Name your custom action.");
    const timestamp = new Date().toISOString();
    const item = {
      id: `local-${crypto.randomUUID()}`, title, action,
      custom_action: typeof input.custom_action === "string" ? input.custom_action : null,
      next_step: typeof input.next_step === "string" ? input.next_step : "",
      status: "not_started", target_date: typeof input.target_date === "string" ? input.target_date : null,
      estimated_cost: typeof input.estimated_cost === "number" ? input.estimated_cost : null,
      currency: typeof input.currency === "string" ? input.currency : "NGN",
      notes: typeof input.notes === "string" ? input.notes : "",
      created_at: timestamp, updated_at: timestamp, completed_at: null, converted_task_id: null,
      _pending_sync: true,
    };
    const pending = await getMeta<{ item: Record<string, unknown>; payload: Record<string, unknown> }[]>("bucket-list-outbox") ?? [];
    pending.push({ item, payload: input });
    await setMeta("bucket-list-outbox", pending);
    return { handled: true, value: { item }, mutationIds: [] };
  }
  const isMilestoneCollection = collection === "milestones" || (collection === "projects" && url.pathname.endsWith("/milestones"));
  const entity = isMilestoneCollection ? "milestone" : ({ tasks: "task", notes: "note", projects: "project" } as const)[collection as "tasks" | "notes" | "projects"];
  if (!entity || (method !== "POST" && method !== "PATCH" && method !== "DELETE")) return { handled: false };
  if (collection === "tasks" && url.pathname === "/tasks/categories") return { handled: false };

  const milestoneProjectId = collection === "projects" && isMilestoneCollection ? decodeURIComponent(rawId ?? "") : undefined;
  const id = isMilestoneCollection && collection === "projects" ? crypto.randomUUID() : rawId ? decodeURIComponent(rawId) : crypto.randomUUID();
  const updatedAt = new Date().toISOString();
  if (method === "DELETE") {
    const previous = await getEntity(entity, id);
    if (!previous && isOnline()) return { handled: false };
    const mutationIds: string[] = [];
    if (entity === "milestone") {
      const tasks = await listEntities<Task>("task");
      for (const task of tasks) {
        if (task.milestone_id === id) {
          const mutation = await queueEntityMutation("task", task.id, "upsert", { ...task, milestone_id: null, updated_at: updatedAt });
          mutationIds.push(mutation.mutation_id);
        }
      }
    }
    if (entity === "project") {
      const milestones = await listEntities<Milestone>("milestone");
      for (const milestone of milestones) {
        if (milestone.project_id === id) {
          const mutation = await queueEntityMutation("milestone", milestone.id, "delete");
          mutationIds.push(mutation.mutation_id);
        }
      }
      const tasks = await listEntities<Task>("task");
      const notes = await listEntities<Note>("note");
      for (const task of tasks) {
        if (task.project_id === id) {
          const mutation = await queueEntityMutation("task", task.id, "upsert", { ...task, project_id: null, milestone_id: null, updated_at: updatedAt });
          mutationIds.push(mutation.mutation_id);
        }
      }
      for (const note of notes) {
        if (note.project_id === id) {
          const mutation = await queueEntityMutation("note", note.id, "upsert", { ...note, project_id: null, updated_at: updatedAt });
          mutationIds.push(mutation.mutation_id);
        }
      }
    }
    const mutation = await queueEntityMutation(entity, id, "delete");
    mutationIds.push(mutation.mutation_id);
    return { handled: true, value: { deleted: true }, mutationIds };
  }

  const input = (body ?? {}) as Record<string, unknown>;
  const previous = rawId ? await getEntity(entity, id) : undefined;
  if (method === "PATCH" && !previous) return { handled: false };
  const parsed =
    entity === "task"
      ? method === "POST"
        ? taskCreateSchema.parse(input)
        : taskUpdateSchema.parse(input)
      : entity === "note"
        ? method === "POST"
          ? noteCreateSchema.parse(input)
          : noteUpdateSchema.parse(input)
        : entity === "milestone"
          ? method === "POST"
            ? milestoneCreateSchema.parse(input)
            : milestoneUpdateSchema.parse(input)
          : method === "POST"
            ? projectCreateSchema.parse(input)
            : projectUpdateSchema.parse(input);
  const value = buildEntity(entity, id, updatedAt, entity === "milestone" ? { ...(parsed as object), project_id: milestoneProjectId ?? (previous as Milestone | undefined)?.project_id } : parsed, previous);
  const mutation = await queueEntityMutation(entity, id, "upsert", value);
  return { handled: true, value: { [entity]: value }, mutationIds: [mutation.mutation_id] };
}

function buildEntity(entity: Entity, id: string, updatedAt: string, input: unknown, previous?: EntityValue): EntityValue {
  if (entity === "task") {
    const fields = input as Partial<Task>;
    const old = previous as Task | undefined;
    const status = fields.status ?? old?.status ?? "todo";
    return {
      id,
      created_at: old?.created_at ?? updatedAt,
      updated_at: updatedAt,
      title: fields.title ?? old?.title ?? "",
      description: fields.description ?? old?.description ?? "",
      status,
      priority: fields.priority ?? old?.priority ?? "medium",
      due_at: fields.due_at === undefined ? old?.due_at ?? null : fields.due_at,
      project_id: fields.project_id === undefined ? old?.project_id ?? null : fields.project_id,
      milestone_id: fields.milestone_id === undefined ? old?.milestone_id ?? null : fields.milestone_id,
      parent_task_id: fields.parent_task_id === undefined ? old?.parent_task_id ?? null : fields.parent_task_id,
      estimated_minutes: fields.estimated_minutes === undefined ? old?.estimated_minutes ?? null : fields.estimated_minutes,
      completed_at: status === "done" ? ((old?.status === "done" ? old.completed_at : updatedAt) as string | null) : null,
    };
  }
  if (entity === "milestone") {
    const fields = input as Partial<Milestone>;
    const old = previous as Milestone | undefined;
    return {
      id,
      created_at: old?.created_at ?? updatedAt,
      updated_at: updatedAt,
      project_id: fields.project_id ?? old?.project_id ?? "",
      name: fields.name ?? old?.name ?? "",
      description: fields.description ?? old?.description ?? "",
      status: fields.status ?? old?.status ?? "planned",
      due_at: fields.due_at === undefined ? old?.due_at ?? null : fields.due_at,
    };
  }
  if (entity === "note") {
    const fields = input as Partial<Note>;
    const old = previous as Note | undefined;
    return {
      id,
      created_at: old?.created_at ?? updatedAt,
      updated_at: updatedAt,
      title: fields.title ?? old?.title ?? "",
      content: fields.content ?? old?.content ?? "",
      project_id: fields.project_id === undefined ? old?.project_id ?? null : fields.project_id,
    };
  }
  const fields = input as Partial<Project>;
  const old = previous as Project | undefined;
  return {
    id,
    created_at: old?.created_at ?? updatedAt,
    updated_at: updatedAt,
    name: fields.name ?? old?.name ?? "",
    description: fields.description ?? old?.description ?? "",
    status: fields.status ?? old?.status ?? "active",
  };
}

export function isOffline(): boolean {
  return !isOnline();
}

export function entityResponseValue(entity: Entity, value: EntityValue): unknown {
  return { [entity]: value };
}
