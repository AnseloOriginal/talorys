import { MILESTONE_STATUSES, PROJECT_STATUSES } from "@talorys/shared";
import { z } from "zod";
import { defineTool, type ToolContext, ToolError } from "./registry";
import { presentTask, resolveMilestone, toDue } from "./tasks";
import { formatLocal, localDayBounds } from "../services/time";

function requireProject(ref: string, ctx: ToolContext) {
  const project = ctx.services.projects.resolve(ref);
  if (!project) throw new ToolError(`Project "${ref}" does not exist. Use list_projects to find it.`);
  return project;
}

const project = z.string().min(1).max(200).describe("Project name or id");
const due = z.string().describe("Local date 'YYYY-MM-DD' in the owner's timezone").nullable().optional();

export const projectDetailTools = [
  defineTool({
    name: "get_project",
    description: "Open one project: its milestones with progress, its open tasks and its notes. Use for any question about a specific project.",
    permission: "read",
    maxCallsPerTurn: 3,
    input: z.object({ project }),
    label: (i) => `Opening project “${i.project}”`,
    execute: (i, ctx) => {
      const p = requireProject(i.project, ctx);
      const bounds = localDayBounds(ctx.timezone);
      const tasks = ctx.services.tasks.list({ project_id: p.id, status: "open", view: "all", limit: 50, dayStart: bounds.start, dayEnd: bounds.end });
      return {
        project: { id: p.id, name: p.name, status: p.status, description: p.description.slice(0, 500) },
        milestones: ctx.services.milestones.list(p.id).map((m) => ({
          id: m.id, name: m.name, status: m.status, progress: m.progress, due: formatLocal(m.due_at, ctx.timezone),
        })),
        open_tasks: tasks.map((t) => ({ ...presentTask(t, ctx.timezone), milestone_id: t.milestone_id ?? null })),
        notes: ctx.services.notes.list({ project_id: p.id, limit: 20 }).map((n) => ({ id: n.id, title: n.title })),
      };
    },
  }),
  defineTool({
    name: "update_project",
    description: "Rename a project, change its description, or set its status.",
    permission: "write",
    maxCallsPerTurn: 3,
    input: z.object({
      project,
      name: z.string().min(1).max(200).optional(),
      description: z.string().max(2000).optional(),
      status: z.enum(PROJECT_STATUSES).optional(),
    }),
    label: (i) => `Updating project “${i.project}”`,
    execute: (i, ctx) => {
      const p = ctx.services.projects.update(requireProject(i.project, ctx).id, { name: i.name, description: i.description, status: i.status });
      return { updated: { id: p.id, name: p.name, status: p.status } };
    },
  }),
  defineTool({
    name: "create_milestone",
    description: "Add a milestone to an existing project.",
    permission: "write",
    maxCallsPerTurn: 5,
    input: z.object({ project, name: z.string().min(1).max(200), description: z.string().max(2000).optional(), due }),
    label: (i) => `Adding milestone “${i.name}”`,
    execute: (i, ctx) => {
      const p = requireProject(i.project, ctx);
      const existing = ctx.services.milestones.list(p.id).find((m) => m.name.toLowerCase() === i.name.trim().toLowerCase());
      if (existing) return { existing: { id: existing.id, name: existing.name } };
      const m = ctx.services.milestones.create(p.id, { name: i.name, description: i.description, due_at: toDue(i.due, ctx) ?? null });
      return { created: { id: m.id, name: m.name, project: p.name } };
    },
  }),
  defineTool({
    name: "update_milestone",
    description: "Change a milestone's name, description, status or due date.",
    permission: "write",
    maxCallsPerTurn: 5,
    input: z.object({
      project,
      milestone: z.string().min(1).max(200).describe("Milestone name or id"),
      name: z.string().min(1).max(200).optional(),
      description: z.string().max(2000).optional(),
      status: z.enum(MILESTONE_STATUSES).optional(),
      due,
    }),
    label: (i) => `Updating milestone “${i.milestone}”`,
    execute: (i, ctx) => {
      const id = resolveMilestone(i.milestone, requireProject(i.project, ctx).id, ctx);
      const dueAt = toDue(i.due, ctx);
      const m = ctx.services.milestones.update(id, {
        ...(i.name ? { name: i.name.trim() } : {}),
        ...(i.description !== undefined ? { description: i.description } : {}),
        ...(i.status ? { status: i.status } : {}),
        ...(dueAt !== undefined ? { due_at: dueAt } : {}),
      });
      return { updated: { id: m.id, name: m.name, status: m.status } };
    },
  }),
  defineTool({
    name: "delete_milestone",
    description: "Propose deleting a milestone. Its tasks are kept. The owner must approve it in the app before anything is deleted.",
    permission: "destructive",
    maxCallsPerTurn: 5,
    input: z.object({ project, milestone: z.string().min(1).max(200).describe("Milestone name or id") }),
    label: (i) => `Proposing to delete milestone “${i.milestone}”`,
    prepare: (i, ctx) => {
      const id = resolveMilestone(i.milestone, requireProject(i.project, ctx).id, ctx);
      return { targetId: id, summary: `Delete milestone “${ctx.services.milestones.get(id)!.name}” (its tasks are kept)` };
    },
    snapshot: (id, ctx) => {
      const m = ctx.services.milestones.get(id);
      return m && [m.name, m.description, m.due_at];
    },
    commit: (id, ctx) => {
      const m = ctx.services.milestones.get(id);
      if (!m) throw new ToolError("This milestone no longer exists.");
      ctx.services.milestones.delete(id);
      ctx.services.activity.record("milestone.deleted", `Deleted milestone “${m.name}” (approved agent action)`);
    },
  }),
];
