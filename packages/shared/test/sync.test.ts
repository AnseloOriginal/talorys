import { describe, expect, it } from "vitest";
import { syncMutationSchema, syncRequestSchema } from "../src/sync";

const base = {
  mutation_id: "067e6162-2a7d-4c62-9aa4-91c3b4e97488",
  entity_id: "task-1",
  client_updated_at: "2026-01-02T03:04:05.000Z",
};

describe("offline sync contracts", () => {
  it("accepts a complete task update and a delete without a payload", () => {
    expect(
      syncMutationSchema.safeParse({
        ...base,
        entity: "task",
        action: "upsert",
        payload: {
          title: "Write docs",
          description: "",
          status: "todo",
          priority: "medium",
          due_at: null,
          project_id: null,
          completed_at: null,
        },
      }).success,
    ).toBe(true);
    expect(syncMutationSchema.safeParse({ ...base, entity: "note", action: "delete" }).success).toBe(true);
  });

  it("rejects malformed identifiers, missing upsert data, and oversized batches", () => {
    expect(syncMutationSchema.safeParse({ ...base, mutation_id: "bad", entity: "task", action: "delete" }).success).toBe(false);
    expect(syncMutationSchema.safeParse({ ...base, entity: "project", action: "upsert" }).success).toBe(false);
    expect(syncRequestSchema.safeParse({ mutations: Array.from({ length: 101 }, () => ({ ...base, entity: "task", action: "delete" })) }).success).toBe(false);
  });
});
