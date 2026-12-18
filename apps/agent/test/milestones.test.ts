import { describe, expect, it } from "vitest";
import { client, inAgent, loggedIn } from "./helpers";

describe("project milestones and task hierarchy", () => {
  it("creates milestones, attaches tasks and subtasks, computes progress, and preserves project boundaries", async () => {
    const c = await loggedIn();
    const { project } = await c.json("/api/projects", { method: "POST", body: { name: "UoPeople" } });
    const { other } = await c.json("/api/projects", { method: "POST", body: { name: "Other project" } }).then((x: any) => ({ other: x.project }));
    const created = await c.call(`/api/projects/${project.id}/milestones`, {
      method: "POST",
      body: { name: "Course assignments", description: "Course-level work" },
    });
    expect(created.status).toBe(201);
    const { milestone } = await created.json() as { milestone: { id: string; project_id: string } };
    expect(milestone.project_id).toBe(project.id);

    const rootResponse = await c.call("/api/tasks", {
      method: "POST",
      body: { title: "Complete course paper", milestone_id: milestone.id, estimated_minutes: 120 },
    });
    expect(rootResponse.status).toBe(201);
    const { task: root } = await rootResponse.json() as { task: { id: string; project_id: string; milestone_id: string; parent_task_id: string | null } };
    expect(root.project_id).toBe(project.id);
    expect(root.milestone_id).toBe(milestone.id);
    expect(root.parent_task_id).toBeNull();

    const childResponse = await c.call("/api/tasks", {
      method: "POST",
      body: { title: "Find research sources", parent_task_id: root.id },
    });
    expect(childResponse.status).toBe(201);
    const { task: child } = await childResponse.json() as { task: { id: string; project_id: string; milestone_id: string; parent_task_id: string } };
    expect(child.project_id).toBe(project.id);
    expect(child.milestone_id).toBe(milestone.id);
    expect(child.parent_task_id).toBe(root.id);

    expect((await c.call("/api/tasks", {
      method: "POST",
      body: { title: "Invalid task", project_id: other.id, milestone_id: milestone.id },
    })).status).toBe(400);

    const { milestones } = await c.json(`/api/projects/${project.id}/milestones`);
    expect(milestones).toHaveLength(1);
    // A parent with children is not double-counted; only the leaf subtask is an actionable unit.
    expect(milestones[0]).toMatchObject({ task_counts: { total: 1, completed: 0 }, progress: 0 });

    await c.call(`/api/tasks/${child.id}`, { method: "PATCH", body: { status: "done" } });
    const completed = await c.json(`/api/projects/${project.id}/milestones`);
    expect(completed.milestones[0]).toMatchObject({ task_counts: { total: 1, completed: 1 }, progress: 100 });

    await c.call(`/api/milestones/${milestone.id}`, { method: "DELETE" });
    const detached = await c.json(`/api/tasks/${root.id}`);
    expect(detached.task.milestone_id).toBeNull();
    expect(detached.task.project_id).toBe(project.id);

    await inAgent((agent) => {
      agent.services.tasks.delete(root.id);
      agent.services.projects.delete(project.id);
      agent.services.projects.delete(other.id);
    });
  });
});
