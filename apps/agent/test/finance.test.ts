import { describe, expect, it } from "vitest";
import { client, loggedIn } from "./helpers";

describe("finance workspace", () => {
  it("creates accounts and records idempotent transactions in the account balance", async () => {
    const c = await loggedIn();
    const accountId = crypto.randomUUID();
    const transactionId = crypto.randomUUID();
    const account = await c.json("/api/finance/accounts", {
      method: "POST",
      body: { id: accountId, name: "Main account", kind: "bank", currency: "NGN", opening_balance_minor: 100000 },
    });
    expect(account.account.name).toBe("Main account");

    const input = {
      id: transactionId, account_id: accountId, kind: "income", amount_minor: 25000,
      currency: "NGN", description: "Payment", category: "work", occurred_at: "2026-12-20T10:00:00.000Z",
    };
    const first = await c.json("/api/finance/transactions", { method: "POST", body: input });
    const retry = await c.json("/api/finance/transactions", { method: "POST", body: input });
    expect(first.transaction.id).toBe(retry.transaction.id);

    const snapshot = await c.json("/api/finance");
    expect(snapshot.accounts.find((item: any) => item.id === accountId).balance_minor).toBe(125000);
    expect(snapshot.transactions.filter((item: any) => item.id === transactionId)).toHaveLength(1);
  });

  it("supports savings goals and budgets and rejects invalid money values", async () => {
    const c = await loggedIn();
    const goal = await c.json("/api/finance/goals", {
      method: "POST",
      body: { id: crypto.randomUUID(), title: "Emergency fund", target_minor: 5000000, saved_minor: 500000,
        monthly_contribution_minor: 100000, currency: "NGN", target_date: "2027-12-31", linked_bucket_item_id: null },
    });
    expect(goal.goal.title).toBe("Emergency fund");
    const budget = await c.json("/api/finance/budgets", {
      method: "POST",
      body: { id: crypto.randomUUID(), name: "Food", category: "food", amount_minor: 800000,
        currency: "NGN", period: "monthly", starts_on: "2026-12-01" },
    });
    expect(budget.budget.period).toBe("monthly");
    const invalid = await c.call("/api/finance/transactions", {
      method: "POST",
      body: { id: crypto.randomUUID(), account_id: crypto.randomUUID(), kind: "expense", amount_minor: -10,
        currency: "NGN", occurred_at: "2026-12-20T10:00:00.000Z" },
    });
    expect(invalid.status).toBe(400);
  });

  it("does not expose financial data without a session", async () => {
    const response = await client().call("/api/finance");
    expect(response.status).toBe(401);
  });
});
