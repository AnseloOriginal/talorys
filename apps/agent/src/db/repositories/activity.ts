import type {
  ActivityWatchEventInput,
  ProductivityActivityEvent,
  ProductivityReport,
  Task,
} from "@talorys/shared";
import { type Database, newId, now } from "../database";
import { ValidationError } from "../../api/errors";

export interface ActivityClassification {
  id: string;
  project_id: string | null;
  milestone_id: string | null;
  task_id: string | null;
  confidence: number;
  rationale: string;
  status: "matched" | "unallocated" | "ignored";
  provider: string;
  model: string;
}

function textValue(data: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = data[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 2000);
  }
  return null;
}

function isIdle(bucketClient: string, bucketType: string, data: Record<string, unknown>): boolean {
  const watcher = `${bucketClient} ${bucketType}`.toLowerCase();
  const status = String(data.status ?? data.state ?? "").toLowerCase();
  if (watcher.includes("afk")) return status === "afk" || status === "idle" || status === "inactive";
  return status === "afk" || status === "idle" || status === "inactive";
}

function normalizeActivityEvent(event: ProductivityActivityEvent): ProductivityActivityEvent {
  return { ...event, is_idle: Boolean(event.is_idle) };
}

export class ActivityRepository {
  constructor(private readonly db: Database) {}

  ingest(events: ActivityWatchEventInput[]): { inserted: number; duplicates: number } {
    let inserted = 0;
    let duplicates = 0;
    const timestamp = now();
    this.db.transaction(() => {
      for (const event of events) {
        const data = event.data as Record<string, unknown>;
        const id = newId();
        const result = this.db.run(
          `INSERT OR IGNORE INTO tal_activity_events
            (id, bucket_id, bucket_client, bucket_type, event_id, occurred_at, duration_seconds,
             application, window_title, browser_url, is_idle, raw_json, classification_status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
          id,
          event.bucket_id,
          event.bucket_client,
          event.bucket_type,
          event.event_id,
          new Date(event.timestamp).toISOString(),
          event.duration,
          textValue(data, "app", "application", "process", "browser"),
          textValue(data, "title", "window_title", "window"),
          textValue(data, "url", "href", "domain"),
          isIdle(event.bucket_client, event.bucket_type, data) ? 1 : 0,
          JSON.stringify(data),
          timestamp,
          timestamp,
        );
        if (result.changes > 0) inserted++;
        else {
          duplicates++;
          // ActivityWatch keeps extending its latest event under the same id, so a re-sent
          // event may be longer than the stored one. Never shrink; keep the classification.
          this.db.run(
            `UPDATE tal_activity_events SET duration_seconds = ?, updated_at = ?
             WHERE bucket_id = ? AND event_id = ? AND duration_seconds < ?`,
            event.duration,
            timestamp,
            event.bucket_id,
            event.event_id,
            event.duration,
          );
        }
      }
    });
    return { inserted, duplicates };
  }

  pending(limit = 80, includeUnallocated = false): ProductivityActivityEvent[] {
    return this.db.all<ProductivityActivityEvent>(
      `SELECT * FROM tal_activity_events
       WHERE classification_status = 'pending'${includeUnallocated ? " OR classification_status = 'unallocated' OR (classification_status = 'matched' AND confidence < 0.8)" : ""}
       ORDER BY occurred_at DESC, id DESC LIMIT ?`,
      Math.min(250, Math.max(1, limit)),
    ).map(normalizeActivityEvent);
  }

  listUnallocated(limit = 200): ProductivityActivityEvent[] {
    return this.db.all<ProductivityActivityEvent>(
      `SELECT * FROM tal_activity_events
       WHERE classification_status IN ('pending','unallocated')
       ORDER BY occurred_at DESC, id DESC LIMIT ?`,
      Math.min(500, Math.max(1, limit)),
    ).map(normalizeActivityEvent);
  }

  /** Delete expired raw activity records according to the owner's retention policy. */
  pruneBefore(cutoff: string): number {
    return this.db.run("DELETE FROM tal_activity_events WHERE occurred_at < ?", cutoff).changes;
  }

  /** Owner-requested deletion removes all raw and classified ActivityWatch records. */
  clearAll(): number {
    return this.db.run("DELETE FROM tal_activity_events").changes;
  }

  status(): { total: number; pending: number; latest_event_at: string | null } {
    const row = this.db.one<{ total: number; pending: number; latest_event_at: string | null }>(
      `SELECT count(*) AS total,
         sum(CASE WHEN classification_status = 'pending' THEN 1 ELSE 0 END) AS pending,
         max(occurred_at) AS latest_event_at
       FROM tal_activity_events`,
    );
    return { total: row?.total ?? 0, pending: row?.pending ?? 0, latest_event_at: row?.latest_event_at ?? null };
  }

  countPending(): number {
    return this.db.one<{ count: number }>(
      `SELECT count(*) AS count FROM tal_activity_events WHERE classification_status = 'pending'`,
    )?.count ?? 0;
  }

  applyClassification(item: ActivityClassification): boolean {
    const current = this.db.one<{ bucket_id: string }>(
      `SELECT bucket_id FROM tal_activity_events WHERE id = ? AND (classification_status IN ('pending','unallocated') OR (classification_status = 'matched' AND confidence < 0.8))`,
      item.id,
    );
    if (!current) return false;

    let projectId = item.project_id;
    let milestoneId = item.milestone_id;
    const taskId = item.task_id;
    let status = item.status;
    if (taskId) {
      const task = this.db.one<{ project_id: string | null; milestone_id: string | null }>(
        `SELECT project_id, milestone_id FROM tal_tasks WHERE id = ?`,
        taskId,
      );
      if (!task) throw new ValidationError("Categorizer selected a task that no longer exists.");
      if (projectId && projectId !== task.project_id) throw new ValidationError("Categorizer task and project do not match.");
      projectId = task.project_id;
      if (milestoneId && milestoneId !== task.milestone_id) throw new ValidationError("Categorizer task and milestone do not match.");
      milestoneId = task.milestone_id;
      status = "matched";
    } else if (milestoneId) {
      const milestone = this.db.one<{ project_id: string }>(
        `SELECT project_id FROM tal_milestones WHERE id = ?`,
        milestoneId,
      );
      if (!milestone) throw new ValidationError("Categorizer selected a milestone that no longer exists.");
      if (projectId && projectId !== milestone.project_id) throw new ValidationError("Categorizer milestone and project do not match.");
      projectId = milestone.project_id;
      status = "matched";
    } else if (projectId) {
      const project = this.db.one(`SELECT 1 AS found FROM tal_projects WHERE id = ?`, projectId);
      if (!project) throw new ValidationError("Categorizer selected a project that no longer exists.");
      status = "matched";
    } else {
      status = status === "ignored" ? "ignored" : "unallocated";
    }
    const ts = now();
    this.db.run(
      `UPDATE tal_activity_events SET classification_status = ?, project_id = ?, milestone_id = ?, task_id = ?,
         confidence = ?, rationale = ?, provider = ?, model = ?, categorized_at = ?, updated_at = ?
       WHERE id = ? AND classification_status IN ('pending','unallocated')`,
      status, projectId, milestoneId, taskId,
      Math.max(0, Math.min(1, item.confidence)),
      item.rationale.slice(0, 1000),
      item.provider.slice(0, 40),
      item.model.slice(0, 160),
      ts, ts, item.id,
    );
    return true;
  }

  manualAssign(id: string, input: { project_id: string | null; milestone_id: string | null; task_id: string | null }): ProductivityActivityEvent {
    let projectId = input.project_id;
    let milestoneId = input.milestone_id;
    const taskId = input.task_id;
    if (taskId) {
      const task = this.db.one<{ project_id: string | null; milestone_id: string | null }>(
        `SELECT project_id, milestone_id FROM tal_tasks WHERE id = ?`,
        taskId,
      );
      if (!task) throw new ValidationError("Task does not exist.");
      if (projectId && projectId !== task.project_id) throw new ValidationError("Selected task does not belong to the selected project.");
      projectId = task.project_id;
      if (milestoneId && milestoneId !== task.milestone_id) throw new ValidationError("Selected task does not belong to the selected milestone.");
      milestoneId = task.milestone_id;
    }
    if (milestoneId) {
      const milestone = this.db.one<{ project_id: string }>(`SELECT project_id FROM tal_milestones WHERE id = ?`, milestoneId);
      if (!milestone) throw new ValidationError("Milestone does not exist.");
      if (projectId && projectId !== milestone.project_id) throw new ValidationError("Milestone does not belong to the selected project.");
      projectId = milestone.project_id;
    }
    if (projectId && !this.db.one(`SELECT 1 AS found FROM tal_projects WHERE id = ?`, projectId)) {
      throw new ValidationError("Project does not exist.");
    }
    const ts = now();
    this.db.run(
      `UPDATE tal_activity_events SET classification_status = ?, project_id = ?, milestone_id = ?, task_id = ?,
         confidence = 1, rationale = 'Manually assigned', provider = 'owner', model = 'manual',
         categorized_at = ?, updated_at = ? WHERE id = ?`,
      projectId || milestoneId || taskId ? "matched" : "unallocated",
      projectId, milestoneId, taskId, ts, ts, id,
    );
    const event = this.db.one<ProductivityActivityEvent>(`SELECT * FROM tal_activity_events WHERE id = ?`, id);
    if (!event) throw new ValidationError("Activity record not found.");
    return normalizeActivityEvent(event);
  }

  ignore(id: string): void {
    const ts = now();
    this.db.run(
      `UPDATE tal_activity_events SET classification_status = 'ignored', project_id = NULL, milestone_id = NULL,
         task_id = NULL, confidence = 1, rationale = 'Ignored by owner', provider = 'owner', model = 'manual',
         categorized_at = ?, updated_at = ? WHERE id = ?`,
      ts, ts, id,
    );
  }

  durationEstimates(since: string): Map<string, { minutes: number; samples: number }> {
    const rows = this.db.all<{ task_id: string; seconds: number; samples: number }>(
      `SELECT task_id, sum(duration_seconds) AS seconds, count(*) AS samples
       FROM tal_activity_events
       WHERE classification_status = 'matched' AND task_id IS NOT NULL
         AND occurred_at >= ? AND is_idle = 0
         AND (lower(bucket_client || ' ' || bucket_id) LIKE '%window%')
       GROUP BY task_id
       HAVING count(*) >= 2`,
      since,
    );
    return new Map(rows.map((row) => [
      row.task_id,
      { minutes: Math.max(5, Math.round(row.seconds / 60)), samples: row.samples },
    ]));
  }

  report(from: string, to: string, tasks: Task[]): ProductivityReport {
    const events = this.db.all<ProductivityActivityEvent>(
      `SELECT * FROM tal_activity_events WHERE occurred_at >= ? AND occurred_at < ? ORDER BY occurred_at`,
      from, to,
    ).map(normalizeActivityEvent);
    const windowEvents = events.filter((event) =>
      `${event.bucket_client} ${event.bucket_id}`.toLowerCase().includes("window") && !event.is_idle,
    );
    const idleEvents = events.filter((event) => event.is_idle);
    const idleIntervals = idleEvents.map((event) => {
      const start = Date.parse(event.occurred_at);
      return { start, end: start + event.duration_seconds * 1000 };
    });

    const activeByApp = new Map<string, number>();
    const activeByProject = new Map<string, { seconds: number; taskIds: Set<string> }>();
    const actualByTask = new Map<string, number>();
    const activeByMilestone = new Map<string, { seconds: number; taskIds: Set<string> }>();
    let totalActive = 0;
    let matched = 0;
    let unallocated = 0;

    for (const event of windowEvents) {
      const start = Date.parse(event.occurred_at);
      const end = start + event.duration_seconds * 1000;
      let activeSeconds = event.duration_seconds;
      for (const idle of idleIntervals) {
        const overlapStart = Math.max(start, idle.start);
        const overlapEnd = Math.min(end, idle.end);
        if (overlapEnd > overlapStart) activeSeconds -= (overlapEnd - overlapStart) / 1000;
      }
      activeSeconds = Math.max(0, activeSeconds);
      if (activeSeconds <= 0) continue;
      totalActive += activeSeconds;
      const app = event.application || "Unknown application";
      activeByApp.set(app, (activeByApp.get(app) ?? 0) + activeSeconds);
      if (event.classification_status === "matched" && event.project_id) {
        matched += activeSeconds;
        const row = activeByProject.get(event.project_id) ?? { seconds: 0, taskIds: new Set<string>() };
        row.seconds += activeSeconds;
        if (event.task_id) {
          row.taskIds.add(event.task_id);
          actualByTask.set(event.task_id, (actualByTask.get(event.task_id) ?? 0) + activeSeconds);
        }
        if (event.milestone_id) {
          const milestone = activeByMilestone.get(event.milestone_id) ?? { seconds: 0, taskIds: new Set<string>() };
          milestone.seconds += activeSeconds;
          if (event.task_id) milestone.taskIds.add(event.task_id);
          activeByMilestone.set(event.milestone_id, milestone);
        }
        activeByProject.set(event.project_id, row);
      } else if (event.classification_status !== "ignored") {
        unallocated += activeSeconds;
      }
    }

    const idleSeconds = idleEvents.reduce((total, event) => total + event.duration_seconds, 0);
    const projectNames = new Map<string, string>();
    for (const row of this.db.all<{ id: string; name: string }>(`SELECT id, name FROM tal_projects`)) projectNames.set(row.id, row.name);
    const byProject = [...activeByProject.entries()].map(([projectId, data]) => ({
      project_id: projectId,
      project_name: projectNames.get(projectId) ?? "Deleted project",
      seconds: Math.round(data.seconds),
      tasks: data.taskIds.size,
    })).sort((a, b) => b.seconds - a.seconds);

    const milestoneDetails = new Map(this.db.all<{ id: string; name: string; project_name: string }>(
      `SELECT m.id, m.name, p.name AS project_name FROM tal_milestones m JOIN tal_projects p ON p.id = m.project_id`,
    ).map((row) => [row.id, row]));
    const taskDetails = new Map(tasks.map((task) => [task.id, task]));
    const byMilestone = [...activeByMilestone.entries()].flatMap(([milestoneId, data]) => {
      const detail = milestoneDetails.get(milestoneId);
      if (!detail) return [];
      return [{
        milestone_id: milestoneId,
        milestone_name: detail.name,
        project_name: detail.project_name,
        seconds: Math.round(data.seconds),
        tasks: data.taskIds.size,
      }];
    }).sort((a, b) => b.seconds - a.seconds);
    const byTask = [...actualByTask.entries()].flatMap(([taskId, seconds]) => {
      const task = taskDetails.get(taskId);
      if (!task) return [];
      return [{
        task_id: taskId,
        task_title: task.title,
        project_name: task.project_id ? projectNames.get(task.project_id) ?? "Unlinked project" : "Standalone",
        seconds: Math.round(seconds),
      }];
    }).sort((a, b) => b.seconds - a.seconds);
    const estimateAccuracy = tasks.flatMap((task) => {
      const actualSeconds = actualByTask.get(task.id);
      if (!task.estimated_minutes || actualSeconds === undefined) return [];
      return [{
        task_id: task.id,
        task_title: task.title,
        estimated_minutes: task.estimated_minutes,
        actual_minutes: Math.round(actualSeconds / 60),
      }];
    });
    const tasksCompleted = tasks.filter((task) =>
      task.status === "done" && !!task.completed_at && task.completed_at >= from && task.completed_at < to,
    ).length;
    const overdueOpenTasks = tasks.filter((task) =>
      task.status !== "done" && !!task.due_at && task.due_at < to,
    ).length;

    return {
      from,
      to,
      total_active_seconds: Math.round(totalActive),
      matched_seconds: Math.round(matched),
      unallocated_seconds: Math.round(unallocated),
      idle_seconds: Math.round(idleSeconds),
      by_project: byProject,
      by_milestone: byMilestone,
      by_task: byTask,
      by_application: [...activeByApp.entries()].map(([application, seconds]) => ({ application, seconds: Math.round(seconds) }))
        .sort((a, b) => b.seconds - a.seconds),
      tasks_completed: tasksCompleted,
      overdue_open_tasks: overdueOpenTasks,
      estimate_accuracy: estimateAccuracy,
      pending_events: this.countPending(),
    };
  }
}
