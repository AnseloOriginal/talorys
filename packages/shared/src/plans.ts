import { z } from "zod";
import { isValidCalendarDate } from "./recurrence";
import { TASK_PRIORITIES } from "./constants";

/** Size limits for a proposed task plan, enforced on the AI's proposal, on edits and on confirmation. */
export const TASK_PLAN_LIMITS = {
  maxTasks: 15,
  maxMilestones: 12,
  title: 200,
  description: 1000,
  taskTitle: 300,
  taskDescription: 2000,
  projectName: 200,
  clientId: 40,
} as const;

/** How long the owner has to review a proposed plan before it expires. */
export const TASK_PLAN_TTL_MS = 24 * 60 * 60_000;

const LOCAL_DUE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/;

/** A due date in the owner's timezone: YYYY-MM-DD or YYYY-MM-DDTHH:MM. */
export const localDueSchema = z.string().trim().refine((v) => {
  const m = v.match(LOCAL_DUE);
  if (!m) return false;
  if (!isValidCalendarDate(Number(m[1]), Number(m[2]), Number(m[3]))) return false;
  return m[4] === undefined || (Number(m[4]) <= 23 && Number(m[5]) <= 59);
}, { message: "Use a real date as YYYY-MM-DD or YYYY-MM-DDTHH:MM", params: { reason: "PLAN_INVALID_DUE" } });

export const planMilestoneSchema = z.object({
  /** Stable ID inside the proposed plan, not a database ID. */
  client_id: z.string().regex(/^[a-z0-9-]+$/i).max(TASK_PLAN_LIMITS.clientId),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).default(""),
  due: localDueSchema.nullable().default(null),
  due_suggested: z.boolean().default(false),
});
export type PlanMilestone = z.infer<typeof planMilestoneSchema>;

export const planTaskSchema = z.object({
  /** Stable id of the proposed task within its plan; never a database id. */
  client_id: z.string().regex(/^[a-z0-9-]+$/i).max(TASK_PLAN_LIMITS.clientId),
  title: z.string().trim().min(1).max(TASK_PLAN_LIMITS.taskTitle),
  description: z.string().trim().max(TASK_PLAN_LIMITS.taskDescription).default(""),
  priority: z.enum(TASK_PRIORITIES),
  due: localDueSchema.nullable().default(null),
  /** True when the date is the agent's suggestion rather than a deadline the owner stated. */
  due_suggested: z.boolean().default(false),
  estimated_minutes: z.number().int().min(1).max(10080).nullable().default(null),
  milestone_client_id: z.string().max(TASK_PLAN_LIMITS.clientId).nullable().default(null),
  parent_client_id: z.string().max(TASK_PLAN_LIMITS.clientId).nullable().default(null),
});
export type PlanTask = z.infer<typeof planTaskSchema>;

export const planProjectSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("none") }),
  z.object({ mode: z.literal("existing"), id: z.string().min(1).max(64), name: z.string().max(TASK_PLAN_LIMITS.projectName).optional() }),
  z.object({ mode: z.literal("new"), name: z.string().trim().min(1).max(TASK_PLAN_LIMITS.projectName) }),
]);
export type PlanProject = z.infer<typeof planProjectSchema>;

/** The editable content of a plan: what the owner reviews and confirms. */
export const taskPlanContentSchema = z
  .object({
    title: z.string().trim().min(1).max(TASK_PLAN_LIMITS.title),
    description: z.string().trim().max(TASK_PLAN_LIMITS.description).default(""),
    project: planProjectSchema.default({ mode: "none" }),
    milestones: z.array(planMilestoneSchema).max(TASK_PLAN_LIMITS.maxMilestones).default([]),
    tasks: z.array(planTaskSchema).min(1, "Keep at least one task").max(TASK_PLAN_LIMITS.maxTasks),
  })
  .superRefine((plan, ctx) => {
    const taskIds = new Set<string>();
    const milestoneIds = new Set<string>();
    plan.milestones.forEach((milestone, i) => {
      if (milestoneIds.has(milestone.client_id)) {
        ctx.addIssue({ code: "custom", path: ["milestones", i, "client_id"], message: "Duplicate milestone id", params: { reason: "PLAN_DUPLICATE_MILESTONE_ID" } });
      }
      milestoneIds.add(milestone.client_id);
    });
    plan.tasks.forEach((task, i) => {
      if (taskIds.has(task.client_id)) {
        ctx.addIssue({ code: "custom", path: ["tasks", i, "client_id"], message: "Duplicate task id", params: { reason: "PLAN_DUPLICATE_TASK_ID" } });
      }
      taskIds.add(task.client_id);
    });
    plan.tasks.forEach((task, i) => {
      if (task.milestone_client_id && !milestoneIds.has(task.milestone_client_id)) {
        ctx.addIssue({ code: "custom", path: ["tasks", i, "milestone_client_id"], message: "Milestone not found in plan", params: { reason: "PLAN_MILESTONE_NOT_FOUND" } });
      }
      if (task.parent_client_id && !taskIds.has(task.parent_client_id)) {
        // Check below after all IDs have been collected; forward references are valid.
      }
    });
    const byId = new Map(plan.tasks.map((task) => [task.client_id, task]));
    plan.tasks.forEach((task, i) => {
      if (task.parent_client_id) {
        const parent = byId.get(task.parent_client_id);
        if (!parent) {
          ctx.addIssue({ code: "custom", path: ["tasks", i, "parent_client_id"], message: "Parent task not found in plan", params: { reason: "PLAN_PARENT_NOT_FOUND" } });
        } else {
          if (parent.client_id === task.client_id || parent.parent_client_id) {
            ctx.addIssue({ code: "custom", path: ["tasks", i, "parent_client_id"], message: "Subtasks may have only one nesting level and cannot be their own parent", params: { reason: "PLAN_INVALID_PARENT" } });
          }
          if ((parent.milestone_client_id ?? null) !== (task.milestone_client_id ?? null)) {
            ctx.addIssue({ code: "custom", path: ["tasks", i, "parent_client_id"], message: "A subtask must inherit its parent's milestone", params: { reason: "PLAN_PARENT_MILESTONE_MISMATCH" } });
          }
        }
      }
    });
  });
export type TaskPlanContent = z.infer<typeof taskPlanContentSchema>;

/** Saves the owner's edits, or confirms a plan, against the revision they were looking at. */
export const taskPlanSubmitSchema = z.object({
  revision: z.number().int().min(1),
  plan: taskPlanContentSchema,
});

export type TaskPlanStatus = "pending" | "confirmed" | "cancelled" | "expired";

export interface TaskPlanResult {
  task_ids: string[];
  milestone_ids?: string[];
  project_id: string | null;
  project_created: boolean;
}

/** A proposed plan as the owner sees it. Nothing in it exists as a task until it is confirmed. */
export interface TaskPlanDraft {
  id: string;
  conversation_id: string;
  revision: number;
  status: TaskPlanStatus;
  plan: TaskPlanContent;
  expires_at: string;
  confirmed_at: string | null;
  result: TaskPlanResult | null;
}

/** Task fields used by AI for tasks and one level of subtasks. */
const proposedTaskInputSchema = z.object({
  title: z.string().trim().min(1).max(TASK_PLAN_LIMITS.taskTitle).describe("Concise, actionable title starting with a verb"),
  description: z.string().trim().max(TASK_PLAN_LIMITS.taskDescription).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  due: localDueSchema.optional().describe("YYYY-MM-DD or YYYY-MM-DDTHH:MM, only if a date is known or clearly implied"),
  due_is_suggestion: z.boolean().optional().describe("true if you chose the date; false/omitted if the owner stated it"),
  estimated_minutes: z.number().int().min(1).max(10080).optional().describe("Estimated active work minutes, when reasonably inferable"),
  subtasks: z.array(z.object({
    title: z.string().trim().min(1).max(TASK_PLAN_LIMITS.taskTitle),
    description: z.string().trim().max(TASK_PLAN_LIMITS.taskDescription).optional(),
    priority: z.enum(TASK_PRIORITIES).optional(),
    due: localDueSchema.optional(),
    due_is_suggestion: z.boolean().optional(),
    estimated_minutes: z.number().int().min(1).max(10080).optional(),
  })).max(8).optional().describe("Optional, actionable child tasks"),
});

const proposedMilestoneInputSchema = z.object({
  title: z.string().trim().min(1).max(200).describe("A meaningful intermediate outcome in the project"),
  description: z.string().trim().max(1000).optional(),
  due: localDueSchema.optional().describe("Milestone deadline, only when given or clearly implied"),
  due_is_suggestion: z.boolean().optional(),
  tasks: z.array(proposedTaskInputSchema).min(1).max(TASK_PLAN_LIMITS.maxTasks),
});

/** Loose enough for small models; strict hierarchy and total limits are enforced on the proposal. */
export const proposedPlanInputSchema = z.object({
  title: z.string().trim().min(1).max(TASK_PLAN_LIMITS.title).describe("Short name of the goal"),
  description: z.string().trim().max(TASK_PLAN_LIMITS.description).optional(),
  existing_project: z.string().max(200).optional().describe("Name or id of an existing project to add milestones and tasks to"),
  new_project: z.string().trim().min(1).max(TASK_PLAN_LIMITS.projectName).optional().describe("Name of a new project, when a new project is requested or clearly useful"),
  tasks: z.array(proposedTaskInputSchema).max(TASK_PLAN_LIMITS.maxTasks).optional().default([]).describe("Tasks directly under the project or standalone; use milestones for intermediate outcomes"),
  milestones: z.array(proposedMilestoneInputSchema).max(TASK_PLAN_LIMITS.maxMilestones).optional().default([]),
}).superRefine((plan, ctx) => {
  const taskCount = plan.tasks.reduce((total, task) => total + 1 + (task.subtasks?.length ?? 0), 0)
    + plan.milestones.reduce((total, milestone) => total + milestone.tasks.reduce((sum, task) => sum + 1 + (task.subtasks?.length ?? 0), 0), 0);
  if (taskCount < 2) ctx.addIssue({ code: "custom", path: ["tasks"], message: "A plan needs at least two tasks", params: { reason: "PLAN_TOO_SMALL" } });
  if (taskCount > TASK_PLAN_LIMITS.maxTasks) ctx.addIssue({ code: "custom", path: ["tasks"], message: `A plan may contain at most ${TASK_PLAN_LIMITS.maxTasks} tasks`, params: { reason: "PLAN_TOO_MANY_TASKS" } });
  const ids = new Set<string>();
  for (const [i, task] of plan.tasks.entries()) {
    const key = task.title.replace(/\s+/g, " ").trim().toLowerCase();
    if (ids.has(key)) ctx.addIssue({ code: "custom", path: ["tasks", i, "title"], message: "Duplicate task title" });
    ids.add(key);
  }
});
export type ProposedPlanInput = z.infer<typeof proposedPlanInputSchema>;

/** Snapshot of a plan stored with the chat message that proposed it. */
export const taskPlanDraftSchema = z.object({
  id: z.string(),
  conversation_id: z.string(),
  revision: z.number(),
  status: z.enum(["pending", "confirmed", "cancelled", "expired"]),
  plan: taskPlanContentSchema,
  expires_at: z.string(),
  confirmed_at: z.string().nullable(),
  result: z.object({
    task_ids: z.array(z.string()),
    milestone_ids: z.array(z.string()).optional(),
    project_id: z.string().nullable(),
    project_created: z.boolean(),
  }).nullable(),
}) satisfies z.ZodType<TaskPlanDraft, unknown>;
