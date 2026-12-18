import { beforeEach, describe, expect, it, vi } from "vitest";
import { cacheApiResponse, canCachePath, offlineRead } from "../src/lib/offline-data";
import { cacheResponse, setMeta, storeEntities } from "../src/lib/local-store";

const { task, project, localState } = vi.hoisted(() => ({
  task: {
    id: "task-1",
    title: "Finish offline dashboard",
    description: "",
    status: "in_progress" as const,
    priority: "high" as const,
    due_at: null,
    project_id: "project-1",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    completed_at: null,
  },
  project: {
    id: "project-1",
    name: "Offline work",
    description: "",
    status: "active" as const,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  },
  localState: { tasks: [] as unknown[], projects: [] as unknown[] },
}));

vi.mock("../src/lib/local-store", () => ({
  cacheResponse: vi.fn(),
  getMeta: vi.fn(async (key: string) => key === "snapshot-loaded" ? true : undefined),
  getEntity: vi.fn(),
  hasEntityState: vi.fn(async () => true),
  listEntities: vi.fn(async <T>(entity: string) => (entity === "task" ? localState.tasks : entity === "project" ? localState.projects : []) as T[]),
  queueEntityMutation: vi.fn(),
  readCachedResponse: vi.fn(async (path: string) => path === "/settings" ? { timezone: "UTC" } : undefined),
  setMeta: vi.fn(),
  storeEntities: vi.fn(),
}));

describe("offline API cache policy", () => {
  it("caches user-visible data while excluding credentials and session endpoints", () => {
    expect(canCachePath("/settings")).toBe(true);
    expect(canCachePath("/conversations/abc")).toBe(true);
    expect(canCachePath("/automations")).toBe(true);
    expect(canCachePath("/auth/session")).toBe(false);
    expect(canCachePath("/remote/tokens")).toBe(false);
    expect(canCachePath("/mcp/servers")).toBe(false);
    expect(canCachePath("/push/key")).toBe(false);
  });
});

describe("offline today overview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localState.tasks = [task];
    localState.projects = [project];
  });

  it("reconstructs the dashboard from local tasks and projects without a cached /today response", async () => {
    const result = await offlineRead<{
      counts: { open: number; today: number };
      focus: { id: string }[];
      projects: { id: string; open_tasks: number; last_activity_at: string }[];
      tasks: { today: { id: string }[] };
    }>("/today");

    expect(result?.counts.open).toBe(1);
    expect(result?.counts.today).toBe(1);
    expect(result?.focus.map((item) => item.id)).toEqual(["task-1"]);
    expect(result?.tasks.today.map((item) => item.id)).toEqual(["task-1"]);
    expect(result?.projects).toEqual([
      expect.objectContaining({
        id: "project-1",
        open_tasks: 1,
        last_activity_at: project.updated_at,
      }),
    ]);
  });
});

describe("offline task categories", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localState.tasks = [task];
    localState.projects = [project];
  });

  it("keeps a task added for today in Today and All Open before it syncs", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T09:00:00.000Z"));
    try {
      const taskAddedForToday = {
        ...task,
        id: "offline-today-task",
        title: "Prepare today's work",
        status: "todo" as const,
        due_at: "2026-12-18T23:59:59.999Z",
      };
      localState.tasks = [taskAddedForToday];

      const today = await offlineRead<{ tasks: { id: string }[]; counts: { today: number } }>(
        "/tasks/categories?category=today&limit=200",
      );
      const open = await offlineRead<{ tasks: { id: string }[]; counts: { open: number } }>(
        "/tasks/categories?category=open&limit=200",
      );

      expect(today?.tasks.map((item) => item.id)).toEqual(["offline-today-task"]);
      expect(today?.counts.today).toBe(1);
      expect(open?.tasks.map((item) => item.id)).toEqual(["offline-today-task"]);
      expect(open?.counts.open).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("offline snapshot bootstrap", () => {
  beforeEach(() => vi.clearAllMocks());

  it("stores the server snapshot as the local task, note and project baseline", async () => {
    const snapshot = { tasks: [task], notes: [], projects: [project] };
    await cacheApiResponse("/sync/snapshot", snapshot);

    expect(cacheResponse).toHaveBeenCalledWith("/sync/snapshot", snapshot);
    expect(storeEntities).toHaveBeenNthCalledWith(1, "task", [task], true);
    expect(storeEntities).toHaveBeenNthCalledWith(2, "note", [], true);
    expect(storeEntities).toHaveBeenNthCalledWith(3, "project", [project], true);
    expect(setMeta).toHaveBeenCalledWith("snapshot-loaded", true);
  });
});
