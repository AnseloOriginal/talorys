import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  meta: new Map<string, unknown>(),
  api: vi.fn(),
}));

vi.mock("../src/lib/local-store", () => ({
  getMeta: vi.fn(async (key: string) => state.meta.get(key)),
  setMeta: vi.fn(async (key: string, value: unknown) => { state.meta.set(key, structuredClone(value)); }),
}));
vi.mock("../src/lib/api", () => ({ api: state.api }));

import { flushFinanceOutbox, queueFinanceWrite } from "../src/lib/finance-offline";

describe("offline finance queue", () => {
  beforeEach(() => {
    state.meta.clear();
    state.api.mockReset();
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
  });

  it("keeps account and transaction writes locally and updates the optimistic balance", async () => {
    await queueFinanceWrite("/finance/accounts", {
      id: "account-1", name: "Cash", kind: "cash", currency: "NGN", opening_balance_minor: 10000,
    });
    await queueFinanceWrite("/finance/transactions", {
      id: "transaction-1", account_id: "account-1", kind: "income", amount_minor: 2500,
      currency: "NGN", description: "Cash received",
    });
    const snapshot = state.meta.get("finance-snapshot") as { accounts: { balance_minor: number }[]; transactions: unknown[] };
    expect(snapshot.accounts[0]?.balance_minor).toBe(12500);
    expect(snapshot.transactions).toHaveLength(1);
    expect(state.meta.get("finance-outbox")).toHaveLength(2);
  });

  it("does not queue the same client-generated record ID twice", async () => {
    const write = { id: "same-id", title: "Emergency savings", target_minor: 100000 };
    await queueFinanceWrite("/finance/goals", write);
    await queueFinanceWrite("/finance/goals", write);
    expect(state.meta.get("finance-outbox")).toHaveLength(1);
    expect((state.meta.get("finance-snapshot") as { goals: unknown[] }).goals).toHaveLength(1);
  });

  it("queues planning categories, allocations, and recurring items offline", async () => {
    await queueFinanceWrite("/finance/categories",{id:"category-1",name:"Rent",currency:"NGN"});
    await queueFinanceWrite("/finance/allocations",{id:"allocation-1",category_id:"category-1",month:"2026-12",amount_minor:50000,currency:"NGN"});
    await queueFinanceWrite("/finance/planned",{id:"planned-1",kind:"expense",amount_minor:10000,currency:"NGN",due_date:"2026-12-31",frequency:"monthly"});
    const snapshot=state.meta.get("finance-snapshot") as {categories:unknown[];allocations:{amount_minor:number}[];planned_transactions:unknown[]};
    expect(snapshot.categories).toHaveLength(1);
    expect(snapshot.allocations[0]?.amount_minor).toBe(50000);
    expect(snapshot.planned_transactions).toHaveLength(1);
    expect(state.meta.get("finance-outbox")).toHaveLength(3);
  });

  it("removes each acknowledged write immediately and retains the rest after a failed sync", async () => {
    await queueFinanceWrite("/finance/accounts", { id: "account-1", name: "Cash", opening_balance_minor: 0 });
    await queueFinanceWrite("/finance/goals", { id: "goal-1", title: "Laptop", target_minor: 100000 });
    state.api.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("offline"));
    await expect(flushFinanceOutbox()).rejects.toThrow("offline");
    expect(state.meta.get("finance-outbox")).toEqual([
      { path: "/finance/goals", body: { id: "goal-1", title: "Laptop", target_minor: 100000 } },
    ]);
  });
});
