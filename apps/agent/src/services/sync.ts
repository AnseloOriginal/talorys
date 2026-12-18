import type { SyncMutation, SyncMutationResult } from "@talorys/shared";
import { type Database, now } from "../db/database";

type Entity = SyncMutation["entity"];

function table(entity: Entity): string {
  switch (entity) {
    case "task":
      return "tal_tasks";
    case "note":
      return "tal_notes";
    case "project":
      return "tal_projects";
    case "milestone":
      return "tal_milestones";
  }
}

function normalizeTimestamp(value: string): string {
  const timestamp = new Date(value);
  if (!Number.isFinite(timestamp.getTime())) throw new Error("Invalid sync timestamp.");
  return timestamp.toISOString();
}

function applyMutation(db: Database, mutation: SyncMutation): SyncMutationResult {
  const id = mutation.entity_id;
  const tableName = table(mutation.entity);
  const updatedAt = normalizeTimestamp(mutation.client_updated_at);
  const existing = db.one<{ updated_at: string }>(`SELECT updated_at FROM ${tableName} WHERE id = ?`, id);
  const tombstone = db.one<{ deleted_at: string }>(
    `SELECT deleted_at FROM tal_sync_tombstones WHERE entity = ? AND entity_id = ?`,
    mutation.entity,
    id,
  );
  const oldTimestamp = Math.max(
    existing ? Date.parse(existing.updated_at) : Number.NEGATIVE_INFINITY,
    tombstone ? Date.parse(tombstone.deleted_at) : Number.NEGATIVE_INFINITY,
  );

  if (mutation.action === "delete") {
    const applied = Date.parse(updatedAt) >= oldTimestamp;
    if (applied) {
      if (mutation.entity === "project") {
        db.run(`UPDATE tal_tasks SET project_id = NULL, milestone_id = NULL, updated_at = ? WHERE project_id = ?`, updatedAt, id);
        db.run(`UPDATE tal_notes SET project_id = NULL, updated_at = ? WHERE project_id = ?`, updatedAt, id);
      } else if (mutation.entity === "milestone") {
        db.run(`UPDATE tal_tasks SET milestone_id = NULL, updated_at = ? WHERE milestone_id = ?`, updatedAt, id);
      }
      db.run(`DELETE FROM ${tableName} WHERE id = ?`, id);
      db.run(
        `INSERT INTO tal_sync_tombstones (entity, entity_id, deleted_at) VALUES (?, ?, ?)
         ON CONFLICT(entity, entity_id) DO UPDATE SET deleted_at = excluded.deleted_at`,
        mutation.entity,
        id,
        updatedAt,
      );
    }
    return { mutation_id: mutation.mutation_id, entity_id: id, applied };
  }

  if (Date.parse(updatedAt) < oldTimestamp) {
    return { mutation_id: mutation.mutation_id, entity_id: id, applied: false };
  }

  const createdAt = existing
    ? db.one<{ created_at: string }>(`SELECT created_at FROM ${tableName} WHERE id = ?`, id)!.created_at
    : updatedAt;

  switch (mutation.entity) {
    case "task": {
      const { payload } = mutation;
      const projectId = db.one(`SELECT 1 AS x FROM tal_projects WHERE id = ?`, payload.project_id) ? payload.project_id : null;
      const milestoneId = payload.milestone_id && db.one(`SELECT 1 AS x FROM tal_milestones WHERE id = ? AND project_id = ?`, payload.milestone_id, projectId)
        ? payload.milestone_id : null;
      const parentTaskId = payload.parent_task_id && db.one(`SELECT 1 AS x FROM tal_tasks WHERE id = ?`, payload.parent_task_id)
        ? payload.parent_task_id : null;
      db.run(
        `INSERT INTO tal_tasks (id, title, description, status, priority, due_at, project_id, milestone_id, parent_task_id, estimated_minutes, created_at, updated_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, description = excluded.description,
           status = excluded.status, priority = excluded.priority, due_at = excluded.due_at,
           project_id = excluded.project_id, milestone_id = excluded.milestone_id,
           parent_task_id = excluded.parent_task_id, estimated_minutes = excluded.estimated_minutes,
           updated_at = excluded.updated_at, completed_at = excluded.completed_at`,
        id, payload.title, payload.description, payload.status, payload.priority, payload.due_at,
        projectId, milestoneId, parentTaskId, payload.estimated_minutes, createdAt, updatedAt, payload.completed_at,
      );
      break;
    }
    case "note": {
      const { payload } = mutation;
      const projectId = db.one(`SELECT 1 AS x FROM tal_projects WHERE id = ?`, payload.project_id) ? payload.project_id : null;
      db.run(
        `INSERT INTO tal_notes (id, title, content, project_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, content = excluded.content,
           project_id = excluded.project_id, updated_at = excluded.updated_at`,
        id, payload.title, payload.content, projectId, createdAt, updatedAt,
      );
      break;
    }
    case "project": {
      const { payload } = mutation;
      db.run(
        `INSERT INTO tal_projects (id, name, description, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description,
           status = excluded.status, updated_at = excluded.updated_at`,
        id, payload.name, payload.description, payload.status, createdAt, updatedAt,
      );
      break;
    }
    case "milestone": {
      const { payload } = mutation;
      const projectExists = db.one(`SELECT 1 AS x FROM tal_projects WHERE id = ?`, payload.project_id);
      if (!projectExists) return { mutation_id: mutation.mutation_id, entity_id: id, applied: false };
      db.run(
        `INSERT INTO tal_milestones (id, project_id, name, description, status, due_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET project_id = excluded.project_id, name = excluded.name,
           description = excluded.description, status = excluded.status, due_at = excluded.due_at,
           updated_at = excluded.updated_at`,
        id, payload.project_id, payload.name, payload.description, payload.status, payload.due_at, createdAt, updatedAt,
      );
      break;
    }
  }
  db.run(`DELETE FROM tal_sync_tombstones WHERE entity = ? AND entity_id = ?`, mutation.entity, id);
  return { mutation_id: mutation.mutation_id, entity_id: id, applied: true };
}

/** Applies an ordered, idempotent batch. Client timestamps provide last-write-wins semantics. */
export function applySyncMutations(db: Database, mutations: SyncMutation[]): SyncMutationResult[] {
  return db.transaction(() => {
    const results: SyncMutationResult[] = [];
    for (const mutation of mutations) {
      const previous = db.one<{ applied: number }>(
        `SELECT applied FROM tal_sync_mutations WHERE mutation_id = ?`,
        mutation.mutation_id,
      );
      if (previous) {
        results.push({ mutation_id: mutation.mutation_id, entity_id: mutation.entity_id, applied: previous.applied === 1 });
        continue;
      }
      const result = applyMutation(db, mutation);
      db.run(
        `INSERT INTO tal_sync_mutations (mutation_id, entity, entity_id, applied, created_at) VALUES (?, ?, ?, ?, ?)`,
        mutation.mutation_id,
        mutation.entity,
        mutation.entity_id,
        result.applied,
        now(),
      );
      results.push(result);
    }
    db.run(`DELETE FROM tal_sync_mutations WHERE created_at < ?`, new Date(Date.now() - 180 * 24 * 3600_000).toISOString());
    return results;
  });
}
