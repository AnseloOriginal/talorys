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

  it("supports category assignments, planned recurring items, and deterministic forecasts", async () => {
    const c = await loggedIn();
    const categoryId = crypto.randomUUID();
    await c.json("/api/finance/categories", { method:"POST", body:{id:categoryId,name:"Rent",currency:"NGN"} });
    await c.json("/api/finance/allocations", { method:"POST", body:{id:crypto.randomUUID(),category_id:categoryId,month:new Date().toISOString().slice(0,7),amount_minor:500000,currency:"NGN"} });
    const accountId=crypto.randomUUID();
    await c.json("/api/finance/accounts", {method:"POST",body:{id:accountId,name:"Current",kind:"bank",currency:"NGN",opening_balance_minor:2000000}});
    await c.json("/api/finance/planned", {method:"POST",body:{id:crypto.randomUUID(),account_id:accountId,kind:"income",amount_minor:300000,currency:"NGN",description:"Salary",category:"work",due_date:new Date().toISOString().slice(0,10),frequency:"monthly",end_date:null}});
    const snapshot=await c.json("/api/finance");
    expect(snapshot.categories).toHaveLength(1);
    expect(snapshot.allocations).toHaveLength(1);
    expect(snapshot.planned_transactions).toHaveLength(1);
    const forecast=await c.json("/api/finance/forecast?currency=NGN&months=3");
    expect(forecast.points).toHaveLength(3);
    expect(forecast.points[0].income_minor).toBe(300000);
    expect(forecast.points[0].closing_minor).toBeGreaterThan(forecast.starting_balance_minor);
    const scenario=await c.json("/api/finance/forecast?currency=NGN&months=3&income_delta_minor=100000");
    expect(scenario.points[0].closing_minor).toBe(forecast.points[0].closing_minor+100000);
  });

  it("does not expose financial data without a session", async () => {
    const response = await client().call("/api/finance");
    expect(response.status).toBe(401);
  });
});
