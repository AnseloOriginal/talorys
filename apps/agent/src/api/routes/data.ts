import {
  memoryCorrectSchema,
  memoryCreateSchema,
  memoryListQuerySchema,
  memoryReviewResolveSchema,
  memoryStatusSchema,
  memoryUpdateSchema,
  type MemoryReview,
  noteCreateSchema,
  noteUpdateSchema,
  projectCreateSchema,
  projectUpdateSchema,
  milestoneCreateSchema,
  milestoneUpdateSchema,
  taskCategoryQuerySchema,
  taskCreateSchema,
  taskListQuerySchema,
  taskUpdateSchema,
} from "@talorys/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app";
import { body, query } from "../middleware";
import { ValidationError } from "../errors";
import { localDayBounds } from "../../services/time";
import { buildToday } from "../../services/today";

/** Tasks, memories, notes and projects. None of these routes need AI. */
export const dataRoutes = new Hono<AppEnv>();

function assertProject(c: { env: AppEnv["Bindings"] }, projectId: string | null | undefined) {
  if (projectId && !c.env.agent.services.projects.get(projectId)) throw new ValidationError("Project does not exist.");
}

function normalizeTaskRelations(s: AppEnv["Bindings"]["agent"]["services"], input: {
  project_id?: string | null;
  milestone_id?: string | null;
  parent_task_id?: string | null;
}, existingId?: string) {
  const parent = input.parent_task_id ? s.tasks.require(input.parent_task_id) : null;
  if (existingId && parent?.id === existingId) throw new ValidationError("A task cannot be its own parent.");
  const milestone = input.milestone_id ? s.milestones.require(input.milestone_id) : null;
  if (parent) {
    if (input.project_id === undefined) input.project_id = parent.project_id;
    if (input.milestone_id === undefined) input.milestone_id = parent.milestone_id ?? null;
    if (input.project_id !== parent.project_id || (input.milestone_id ?? null) !== (parent.milestone_id ?? null)) {
      throw new ValidationError("A subtask must remain in its parent task's project and milestone.");
    }
  }
  if (milestone) {
    if (input.project_id === undefined) input.project_id = milestone.project_id;
    if (input.project_id !== milestone.project_id) throw new ValidationError("A task's milestone must belong to the same project.");
  }
}

// ---------- Today ----------

dataRoutes.get("/today", (c) => c.json(buildToday(c.env.agent.services)));

// ---------- Tasks ----------

dataRoutes.get("/tasks", (c) => {
  const q = query(c, taskListQuerySchema);
  const s = c.env.agent.services;
  const bounds = localDayBounds(s.settings.get().timezone);
  return c.json({ tasks: s.tasks.list({ ...q, dayStart: bounds.start, dayEnd: bounds.end }), today: bounds });
});

// Dashboard categories have their own contract so existing `view` consumers keep their filters.
dataRoutes.get("/tasks/categories", (c) => {
  const { category, project_id, milestone_id, limit, offset } = query(c, taskCategoryQuerySchema);
  const s = c.env.agent.services;
  const at = new Date();
  const bounds = { now: at.toISOString(), nextDay: localDayBounds(s.settings.get().timezone, at).end };
  return c.json({
    tasks: s.tasks.listCategory(category, bounds, limit, project_id, offset, milestone_id),
    counts: s.tasks.counts(bounds, project_id, milestone_id),
  });
});

dataRoutes.post("/tasks", async (c) => {
  const input = await body(c, taskCreateSchema);
  const s = c.env.agent.services;
  normalizeTaskRelations(s, input);
  assertProject(c, input.project_id);
  return c.json({ task: s.tasks.create(input) }, 201);
});

dataRoutes.get("/tasks/:id", (c) => c.json({ task: c.env.agent.services.tasks.require(c.req.param("id")) }));

dataRoutes.patch("/tasks/:id", async (c) => {
  const patch = await body(c, taskUpdateSchema);
  const s = c.env.agent.services;
  const current = s.tasks.require(c.req.param("id"));
  const changingParent = patch.parent_task_id !== undefined && patch.parent_task_id !== (current.parent_task_id ?? null);
  const merged = {
    ...patch,
    project_id: patch.project_id !== undefined
      ? patch.project_id
      : changingParent && current.project_id === null
        ? undefined
        : current.project_id,
    milestone_id: patch.milestone_id !== undefined
      ? patch.milestone_id
      : changingParent && !current.milestone_id
        ? undefined
        : current.milestone_id ?? null,
    parent_task_id: patch.parent_task_id !== undefined ? patch.parent_task_id : current.parent_task_id ?? null,
  };
  normalizeTaskRelations(s, merged, current.id);
  assertProject(c, merged.project_id);
  return c.json({ task: s.tasks.update(current.id, { ...patch, project_id: merged.project_id, milestone_id: merged.milestone_id, parent_task_id: merged.parent_task_id }) });
});

dataRoutes.delete("/tasks/:id", (c) => {
  c.env.agent.services.tasks.delete(c.req.param("id"));
  return c.json({ deleted: true });
});

// ---------- Memories ----------
// Responses never include embeddings; vectors stay server-side.

dataRoutes.get("/memories", (c) => {
  const q = query(c, memoryListQuerySchema);
  const s = c.env.agent.services;
  return c.json({
    memories: s.memories.list({ q: q.q, category: q.category, status: q.status }),
    total: s.memories.count(),
    counts: { active: s.memories.count("active"), historical: s.memories.count("historical"), review: s.memories.count("review") },
  });
});

dataRoutes.post("/memories", async (c) => {
  const input = await body(c, memoryCreateSchema);
  const result = await c.env.agent.services.memoryHistory.create({ ...input, source: c.get("remote") ? "remote" : "manual" }, { signal: c.req.raw.signal });
  return c.json({ memory: result.memory, superseded: result.superseded, reviews: result.reviews.length }, 201);
});

dataRoutes.patch("/memories/:id", async (c) => {
  const patch = await body(c, memoryUpdateSchema);
  const result = await c.env.agent.services.memoryHistory.update(c.req.param("id"), patch, { signal: c.req.raw.signal });
  return c.json({ memory: result.memory, superseded: result.superseded, reviews: result.reviews.length });
});

dataRoutes.delete("/memories/:id", (c) => {
  c.env.agent.services.memoryHistory.delete(c.req.param("id"));
  return c.json({ deleted: true });
});

dataRoutes.delete("/memories", async (c) => {
  await body(c, z.object({ confirm: z.literal("DELETE") }));
  const s = c.env.agent.services;
  const deleted = s.memoryHistory.clear();
  s.activity.record("privacy.memories_cleared", `Cleared ${deleted} memories`);
  return c.json({ deleted });
});

dataRoutes.get("/memories/reviews", (c) => {
  const s = c.env.agent.services;
  const reviews: MemoryReview[] = s.memories.listReviews().flatMap((r) => {
    const memory = s.memories.get(r.memory_id);
    const other = s.memories.get(r.other_id);
    return memory && other ? [{ id: r.id, memory, other, relationship: r.relationship, reason: r.reason, created_at: r.created_at }] : [];
  });
  return c.json({ reviews });
});

// Registered after the named /memories/reviews route so that path is not taken as an id.
dataRoutes.get("/memories/:id", (c) => c.json({ memory: c.env.agent.services.memories.require(c.req.param("id")) }));

dataRoutes.post("/memories/reviews/:id", async (c) => {
  const { action } = await body(c, memoryReviewResolveSchema);
  return c.json(c.env.agent.services.memoryHistory.resolveReview(c.req.param("id"), action));
});

dataRoutes.get("/memories/:id/history", (c) => c.json(c.env.agent.services.memoryHistory.lifecycle.history(c.req.param("id"))));

dataRoutes.post("/memories/:id/status", async (c) => {
  const { status } = await body(c, memoryStatusSchema);
  return c.json({ memory: c.env.agent.services.memoryHistory.lifecycle.setStatus(c.req.param("id"), status) });
});

/** Saves a newer version of a fact; the old one is kept as history. */
dataRoutes.post("/memories/:id/correct", async (c) => {
  const input = await body(c, memoryCorrectSchema);
  const result = await c.env.agent.services.memoryHistory.correct(c.req.param("id"), input.content, input.category, { signal: c.req.raw.signal });
  return c.json({ memory: result.memory, superseded: result.superseded, reviews: result.reviews.length }, 201);
});

// ---------- Notes ----------

/**
 * Body limits count bytes, the note schema counts characters (200,000). One character can take up to
 * 6 bytes in JSON (a \u escape; a CJK character is 3, an emoji 4 for its two), plus room for the other fields.
 */
const NOTE_BODY_BYTES = 200_000 * 6 + 16 * 1024;

dataRoutes.get("/notes", (c) => {
  const q = query(c, z.object({ q: z.string().max(200).optional(), project_id: z.string().max(64).optional() }));
  return c.json({ notes: c.env.agent.services.notes.list(q) });
});

dataRoutes.post("/notes", async (c) => {
  const input = await body(c, noteCreateSchema, NOTE_BODY_BYTES);
  assertProject(c, input.project_id);
  return c.json({ note: c.env.agent.services.notes.create(input) }, 201);
});

dataRoutes.get("/notes/:id", (c) => c.json({ note: c.env.agent.services.notes.require(c.req.param("id")) }));

dataRoutes.patch("/notes/:id", async (c) => {
  const patch = await body(c, noteUpdateSchema, NOTE_BODY_BYTES);
  assertProject(c, patch.project_id);
  return c.json({ note: c.env.agent.services.notes.update(c.req.param("id"), patch) });
});

dataRoutes.delete("/notes/:id", (c) => {
  c.env.agent.services.notes.delete(c.req.param("id"));
  return c.json({ deleted: true });
});

// ---------- Projects ----------

dataRoutes.get("/projects", (c) => c.json({ projects: c.env.agent.services.projects.list() }));
dataRoutes.get("/projects/:id", (c) => {
  const s = c.env.agent.services;
  const project = s.projects.require(c.req.param("id"));
  return c.json({ project, task_counts: s.tasks.projectCounts(project.id) });
});

dataRoutes.post("/projects", async (c) => {
  const input = await body(c, projectCreateSchema);
  return c.json({ project: c.env.agent.services.projects.create(input) }, 201);
});

dataRoutes.patch("/projects/:id", async (c) => {
  const patch = await body(c, projectUpdateSchema);
  return c.json({ project: c.env.agent.services.projects.update(c.req.param("id"), patch) });
});

dataRoutes.get("/projects/:id/milestones", (c) => {
  const s = c.env.agent.services;
  const project = s.projects.require(c.req.param("id"));
  return c.json({ milestones: s.milestones.list(project.id) });
});

dataRoutes.post("/projects/:id/milestones", async (c) => {
  const input = await body(c, milestoneCreateSchema);
  const s = c.env.agent.services;
  const project = s.projects.require(c.req.param("id"));
  return c.json({ milestone: s.milestones.create(project.id, input) }, 201);
});

dataRoutes.get("/milestones/:id", (c) => c.json({ milestone: c.env.agent.services.milestones.require(c.req.param("id")) }));

dataRoutes.patch("/milestones/:id", async (c) => {
  const input = await body(c, milestoneUpdateSchema);
  return c.json({ milestone: c.env.agent.services.milestones.update(c.req.param("id"), input) });
});

dataRoutes.delete("/milestones/:id", (c) => {
  c.env.agent.services.milestones.delete(c.req.param("id"));
  return c.json({ deleted: true });
});

dataRoutes.delete("/projects/:id", (c) => {
  c.env.agent.services.projects.delete(c.req.param("id"));
  return c.json({ deleted: true });
});
