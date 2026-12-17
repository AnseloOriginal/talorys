import { z } from "zod";
import { TASK_PRIORITIES } from "./constants";
import { PROJECT_STATUSES, TASK_STATUSES } from "./schemas";
import type { Note, Project, Task } from "./schemas";

const id = z.string().min(1).max(64);
const isoDate = z.string().datetime({ offset: true });

const taskPayload = z.object({
  title: z.string().trim().min(1).max(300),
  description: z.string().max(10_000),
  status: z.enum(TASK_STATUSES),
  priority: z.enum(TASK_PRIORITIES),
  due_at: isoDate.nullable(),
  project_id: id.nullable(),
  completed_at: isoDate.nullable(),
});

const notePayload = z.object({
  title: z.string().trim().min(1).max(300),
  content: z.string().max(200_000),
  project_id: id.nullable(),
});

const projectPayload = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(5000),
  status: z.enum(PROJECT_STATUSES),
});

const mutationBase = {
  mutation_id: z.string().uuid(),
  entity_id: id,
  client_updated_at: isoDate,
};

export const syncMutationSchema = z.union([
  z.object({ ...mutationBase, entity: z.literal("task"), action: z.literal("upsert"), payload: taskPayload }),
  z.object({ ...mutationBase, entity: z.literal("task"), action: z.literal("delete") }),
  z.object({ ...mutationBase, entity: z.literal("note"), action: z.literal("upsert"), payload: notePayload }),
  z.object({ ...mutationBase, entity: z.literal("note"), action: z.literal("delete") }),
  z.object({ ...mutationBase, entity: z.literal("project"), action: z.literal("upsert"), payload: projectPayload }),
  z.object({ ...mutationBase, entity: z.literal("project"), action: z.literal("delete") }),
]);

export const syncRequestSchema = z.object({ mutations: z.array(syncMutationSchema).min(1).max(100) });

export const nativeLoginSchema = z.object({ password: z.string().min(1).max(256) });

export interface NativeLoginResponse {
  token: string;
  expires_at: string;
}

export type SyncMutation = z.infer<typeof syncMutationSchema>;

export interface SyncMutationResult {
  mutation_id: string;
  entity_id: string;
  applied: boolean;
}

export interface SyncResponse {
  results: SyncMutationResult[];
}

export interface SyncSnapshot {
  tasks: Task[];
  notes: Note[];
  projects: Project[];
}
