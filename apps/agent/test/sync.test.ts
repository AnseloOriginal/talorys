import { describe, expect, it } from "vitest";
import { client, loggedIn } from "./helpers";

const projectId = "22222222-2222-4222-8222-222222222222";
const taskId = "33333333-3333-4333-8333-333333333333";
const mutationId = "44444444-4444-4444-8444-444444444444";

describe("offline sync", () => {
  it("applies mutations idempotently and rejects stale updates after a delete", async () => {
    const c = await loggedIn();
    const project = {
      mutation_id: "11111111-1111-4111-8111-111111111111",
      entity: "project",
      action: "upsert",
      entity_id: projectId,
      client_updated_at: "2026-01-01T00:00:00.000Z",
      payload: { name: "Garden", description: "", status: "active" },
    };
    const first = await c.json("/api/sync", { method: "POST", body: { mutations: [project] } });
    expect(first.results).toEqual([{ mutation_id: project.mutation_id, entity_id: projectId, applied: true }]);
    expect((await c.json("/api/sync", { method: "POST", body: { mutations: [project] } })).results[0].applied).toBe(true);

    const task = {
      mutation_id: mutationId,
      entity: "task",
      action: "upsert",
      entity_id: taskId,
      client_updated_at: "2026-01-02T00:00:00.000Z",
      payload: {
        title: "Water plants",
        description: "",
        status: "todo",
        priority: "medium",
        due_at: null,
        project_id: projectId,
        completed_at: null,
      },
    };
    expect((await c.json("/api/sync", { method: "POST", body: { mutations: [task] } })).results[0].applied).toBe(true);

    const snapshot = await c.json("/api/sync/snapshot");
    expect(snapshot.projects.some((item: { id: string; name: string }) => item.id === projectId && item.name === "Garden")).toBe(true);
    expect(snapshot.tasks.some((item: { id: string; title: string }) => item.id === taskId && item.title === "Water plants")).toBe(true);

    const deletion = {
      mutation_id: "55555555-5555-4555-8555-555555555555",
      entity: "task",
      action: "delete",
      entity_id: taskId,
      client_updated_at: "2026-01-03T00:00:00.000Z",
    };
    expect((await c.json("/api/sync", { method: "POST", body: { mutations: [deletion] } })).results[0].applied).toBe(true);
    const stale = { ...task, mutation_id: "66666666-6666-4666-8666-666666666666" };
    expect((await c.json("/api/sync", { method: "POST", body: { mutations: [stale] } })).results[0].applied).toBe(false);
    expect((await c.json("/api/tasks?limit=500")).tasks.some((item: { id: string }) => item.id === taskId)).toBe(false);
  });

  it("keeps the newest timestamped edit and rejects stale edits and deletes", async () => {
    const c = await loggedIn();
    const id = "77777777-7777-4777-8777-777777777777";
    const base = {
      entity: "project",
      action: "upsert",
      entity_id: id,
      payload: { name: "Initial", description: "", status: "active" },
    };
    const send = (mutation_id: string, client_updated_at: string, name: string) =>
      c.json("/api/sync", {
        method: "POST",
        body: {
          mutations: [{
            ...base,
            mutation_id,
            client_updated_at,
            payload: { ...base.payload, name },
          }],
        },
      });

    expect((await send("88888888-8888-4888-8888-888888888888", "2026-01-01T00:00:00.000Z", "Initial")).results[0].applied).toBe(true);
    expect((await send("99999999-9999-4999-8999-999999999999", "2026-01-03T00:00:00.000Z", "Newest")).results[0].applied).toBe(true);
    expect((await send("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "2026-01-02T00:00:00.000Z", "Stale")).results[0].applied).toBe(false);

    const staleDelete = await c.json("/api/sync", {
      method: "POST",
      body: {
        mutations: [{
          mutation_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          entity: "project",
          action: "delete",
          entity_id: id,
          client_updated_at: "2026-01-02T12:00:00.000Z",
        }],
      },
    });
    expect(staleDelete.results[0].applied).toBe(false);
    const snapshot = await c.json("/api/sync/snapshot");
    expect(snapshot.projects.find((item: { id: string }) => item.id === id)?.name).toBe("Newest");
  });

  it("requires an authenticated owner session for snapshots and mutations", async () => {
    const anonymous = client();
    expect((await anonymous.call("/api/sync/snapshot")).status).toBe(401);
    expect((await anonymous.call("/api/sync", { method: "POST", body: { mutations: [] } })).status).toBe(401);
  });
});
