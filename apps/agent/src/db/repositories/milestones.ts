import type { Milestone, MilestoneSummary } from "@talorys/shared";
import { type Database, newId, now } from "../database";
import { NotFoundError } from "../../api/errors";

export class MilestoneRepository {
  constructor(private readonly db: Database) {}

  list(projectId: string): MilestoneSummary[] {
    return this.db.all<MilestoneSummary>(
      `SELECT m.*,
        (SELECT count(*) FROM tal_tasks t
          WHERE t.milestone_id = m.id
            AND NOT EXISTS (SELECT 1 FROM tal_tasks child WHERE child.parent_task_id = t.id)) AS total,
        (SELECT count(*) FROM tal_tasks t
          WHERE t.milestone_id = m.id AND t.status = 'done'
            AND NOT EXISTS (SELECT 1 FROM tal_tasks child WHERE child.parent_task_id = t.id)) AS completed
       FROM tal_milestones m WHERE m.project_id = ?
       ORDER BY CASE m.status WHEN 'in_progress' THEN 0 WHEN 'planned' THEN 1 ELSE 2 END, m.due_at IS NULL, m.due_at, m.created_at`,
      projectId,
    ).map((row) => ({
      ...row,
      task_counts: { total: Number((row as unknown as { total: number }).total), completed: Number((row as unknown as { completed: number }).completed) },
      progress: Number((row as unknown as { total: number }).total) === 0
        ? 0
        : Math.round(Number((row as unknown as { completed: number }).completed) / Number((row as unknown as { total: number }).total) * 100),
    }));
  }

  get(id: string): Milestone | null {
    return this.db.one<Milestone>(`SELECT * FROM tal_milestones WHERE id = ?`, id);
  }

  require(id: string): Milestone {
    const milestone = this.get(id);
    if (!milestone) throw new NotFoundError("Milestone not found");
    return milestone;
  }

  create(projectId: string, input: { name: string; description?: string; status?: Milestone["status"]; due_at?: string | null }): Milestone {
    const ts = now();
    const milestone: Milestone = {
      id: newId(),
      project_id: projectId,
      name: input.name.trim(),
      description: input.description ?? "",
      status: input.status ?? "planned",
      due_at: input.due_at ?? null,
      created_at: ts,
      updated_at: ts,
    };
    this.db.run(
      `INSERT INTO tal_milestones (id, project_id, name, description, status, due_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      milestone.id, milestone.project_id, milestone.name, milestone.description, milestone.status,
      milestone.due_at, milestone.created_at, milestone.updated_at,
    );
    return milestone;
  }

  update(id: string, patch: Partial<Pick<Milestone, "name" | "description" | "status" | "due_at">>): Milestone {
    const current = this.require(id);
    const next: Milestone = { ...current, ...patch, updated_at: now() };
    this.db.run(
      `UPDATE tal_milestones SET name = ?, description = ?, status = ?, due_at = ?, updated_at = ? WHERE id = ?`,
      next.name, next.description, next.status, next.due_at, next.updated_at, id,
    );
    return next;
  }

  delete(id: string): void {
    this.require(id);
    this.db.run(`DELETE FROM tal_milestones WHERE id = ?`, id);
  }
}
