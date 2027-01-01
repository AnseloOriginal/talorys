import { describe, expect, it } from "vitest";
import { inAgent, loggedIn } from "./helpers";

describe("ActivityWatch ingestion and classification", () => {
  it("extends a re-sent event's duration and never shrinks it", async () => {
    await inAgent((agent) => {
      const records = agent.services.activityRecords;
      const event = {
        bucket_id: "aw-watcher-window_growth",
        bucket_client: "aw-watcher-window",
        bucket_type: "currentwindow",
        event_id: "7",
        timestamp: new Date().toISOString(),
        duration: 5,
        data: { app: "Code.exe", title: "growing" },
      };
      try {
        records.ingest([event]);
        records.ingest([{ ...event, duration: 90 }]);
        records.ingest([{ ...event, duration: 10 }]);
        expect(records.pending(10).find((row) => row.event_id === "7")!.duration_seconds).toBe(90);
      } finally {
        records.clearAll();
      }
    });
  });

  it("deduplicates bucket events, matches work and reports active versus idle time", async () => {
    await inAgent((agent) => {
      const s = agent.services;
      const project = s.projects.create({ name: `Activity project ${crypto.randomUUID()}` });
      const milestone = s.milestones.create(project.id, { name: "Activity milestone" });
      const task = s.tasks.create({ title: "Implement feature", project_id: project.id, milestone_id: milestone.id, estimated_minutes: 60 });
      const now = new Date();
      const from = new Date(now.getTime() - 60_000).toISOString();
      const to = new Date(now.getTime() + 60_000).toISOString();
      const windowEvent = {
        bucket_id: "aw-watcher-window_test-host",
        bucket_client: "aw-watcher-window",
        bucket_type: "currentwindow",
        event_id: "101",
        timestamp: new Date(now.getTime() - 30_000).toISOString(),
        duration: 3600,
        data: { app: "Code.exe", title: "Talorys - app.ts" },
      };
      const idleEvent = {
        bucket_id: "aw-watcher-afk_test-host",
        bucket_client: "aw-watcher-afk",
        bucket_type: "afkstatus",
        event_id: "55",
        timestamp: new Date(now.getTime() - 10_000).toISOString(),
        duration: 300,
        data: { status: "afk" },
      };
      try {
        expect(s.activityRecords.ingest([windowEvent, idleEvent])).toEqual({ inserted: 2, duplicates: 0 });
        expect(s.activityRecords.ingest([windowEvent])).toEqual({ inserted: 0, duplicates: 1 });
        const pending = s.activityRecords.pending(10);
        expect(pending).toHaveLength(2);
        const active = pending.find((event) => event.event_id === "101")!;
        const idle = pending.find((event) => event.event_id === "55")!;
        expect(active).toMatchObject({ application: "Code.exe", window_title: "Talorys - app.ts", is_idle: false });
        expect(idle).toMatchObject({ is_idle: true });
        expect(s.activityRecords.applyClassification({
          id: active.id,
          project_id: project.id,
          milestone_id: milestone.id,
          task_id: task.id,
          confidence: 0.96,
          rationale: "The active editor title and task details are a strong match.",
          status: "matched",
          provider: "groq",
          model: "test-model",
        })).toBe(true);
        expect(s.activityRecords.applyClassification({
          id: idle.id,
          project_id: null,
          milestone_id: null,
          task_id: null,
          confidence: 1,
          rationale: "Idle activity.",
          status: "ignored",
          provider: "system",
          model: "idle-filter",
        })).toBe(true);
        const report = s.activityRecords.report(from, to, [task]);
        // The 300-second AFK event overlaps the one-hour window event and is not active time.
        expect(report.total_active_seconds).toBe(3300);
        expect(report.total_active_seconds + report.idle_seconds).toBe(3600);
        expect(report.matched_seconds).toBe(3300);
        expect(report.idle_seconds).toBe(300);
        expect(report.by_project).toMatchObject([{ project_id: project.id, project_name: project.name, seconds: 3300, tasks: 1 }]);
        expect(report.by_milestone).toMatchObject([{ milestone_id: milestone.id, milestone_name: milestone.name, project_name: project.name, seconds: 3300, tasks: 1 }]);
        expect(report.by_task).toMatchObject([{ task_id: task.id, task_title: task.title, project_name: project.name, seconds: 3300 }]);
        expect(report.estimate_accuracy).toMatchObject([{ task_id: task.id, estimated_minutes: 60, actual_minutes: 55 }]);
      } finally {
        s.db.run("DELETE FROM tal_activity_events WHERE bucket_id IN (?, ?)", windowEvent.bucket_id, idleEvent.bucket_id);
        s.tasks.delete(task.id);
        s.milestones.delete(milestone.id);
        s.projects.delete(project.id);
      }
    });
  });

  it("requires explicit consent before accepting ActivityWatch uploads", async () => {
    const owner = await loggedIn();
    const event = {
      bucket_id: "aw-watcher-window_consent-test",
      bucket_client: "aw-watcher-window",
      bucket_type: "currentwindow",
      event_id: "1",
      timestamp: new Date().toISOString(),
      duration: 10,
      data: { app: "Editor", title: "Consent test" },
    };
    try {
      const denied = await owner.call("/api/productivity/activity/ingest", { method: "POST", body: { events: [event] } });
      expect(denied.status).toBe(403);
      await owner.call("/api/settings", { method: "PATCH", body: { activityWatch: { enabled: true } } });
      const accepted = await owner.call("/api/productivity/activity/ingest", { method: "POST", body: { events: [event] } });
      expect(accepted.status).toBe(202);
      const status = await owner.json("/api/productivity/activity/status");
      expect(status).toMatchObject({ enabled: true, total: 1, retention_days: 30 });
    } finally {
      // This test opts in and uploads a record; leave the isolated test agent clean.
      await owner.call("/api/productivity/activity", { method: "DELETE", body: { confirm: "DELETE" } });
    }
  });

  it("prunes expired activity and supports owner-requested deletion", async () => {
    await inAgent((agent) => {
      const s = agent.services;
      const bucket = "aw-watcher-window_retention-" + crypto.randomUUID();
      const oldEvent = {
        bucket_id: bucket,
        bucket_client: "aw-watcher-window",
        bucket_type: "currentwindow",
        event_id: "old",
        timestamp: new Date(Date.now() - 3 * 86_400_000).toISOString(),
        duration: 30,
        data: { app: "Editor", title: "Old work" },
      };
      const recentEvent = { ...oldEvent, event_id: "recent", timestamp: new Date().toISOString() };
      try {
        expect(s.activityRecords.ingest([oldEvent, recentEvent]).inserted).toBe(2);
        expect(s.activityRecords.pruneBefore(new Date(Date.now() - 86_400_000).toISOString())).toBe(1);
        expect(s.activityRecords.status().total).toBe(1);
        expect(s.activityRecords.clearAll()).toBe(1);
        expect(s.activityRecords.status().total).toBe(0);
      } finally {
        s.db.run("DELETE FROM tal_activity_events WHERE bucket_id = ?", bucket);
      }
    });
  });

  it("rejects task/project mismatches in AI assignments", async () => {
    await inAgent((agent) => {
      const s = agent.services;
      const first = s.projects.create({ name: `First ${crypto.randomUUID()}` });
      const second = s.projects.create({ name: `Second ${crypto.randomUUID()}` });
      const task = s.tasks.create({ title: "First task", project_id: first.id });
      const [event] = [{
        bucket_id: "aw-watcher-window_validation",
        bucket_client: "aw-watcher-window",
        bucket_type: "currentwindow",
        event_id: "1",
        timestamp: new Date().toISOString(),
        duration: 15,
        data: { app: "Editor", title: "Unknown" },
      }];
      try {
        s.activityRecords.ingest([event]);
        const record = s.activityRecords.pending(1)[0]!;
        expect(() => s.activityRecords.applyClassification({
          id: record.id,
          project_id: second.id,
          milestone_id: null,
          task_id: task.id,
          confidence: 0.9,
          rationale: "test",
          status: "matched",
          provider: "gemini",
          model: "test",
        })).toThrow(/do not match/i);
      } finally {
        s.db.run("DELETE FROM tal_activity_events WHERE bucket_id = ?", event.bucket_id);
        s.tasks.delete(task.id);
        s.projects.delete(first.id);
        s.projects.delete(second.id);
      }
    });
  });
});
