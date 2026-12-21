import { z } from "zod";
import { Hono } from "hono";
import type { AppEnv } from "../app";
import { body } from "../middleware";

export const financeRoutes = new Hono<AppEnv>();
const id = z.string().uuid();
const currency = z.string().trim().length(3).transform((v) => v.toUpperCase());
const accountSchema = z.object({
  id, name: z.string().trim().min(1).max(100), kind: z.enum(["cash","bank","wallet","other"]),
  currency, opening_balance_minor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});
const transactionSchema = z.object({
  id, account_id: id, kind: z.enum(["income","expense","deposit","withdrawal"]),
  amount_minor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), currency,
  description: z.string().max(500).default(""), category: z.string().trim().max(80).default("other"),
  occurred_at: z.string().datetime({ offset: true }),
});
const goalSchema = z.object({
  id, title: z.string().trim().min(1).max(160), target_minor: z.number().int().positive(),
  currency, saved_minor: z.number().int().min(0), monthly_contribution_minor: z.number().int().min(0),
  target_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(), linked_bucket_item_id: z.string().max(64).nullable(),
}).refine((v) => v.saved_minor <= v.target_minor, { path: ["saved_minor"], message: "Savings cannot exceed the target." });
const budgetSchema = z.object({
  id, name: z.string().trim().min(1).max(120), category: z.string().trim().max(80).default("general"),
  amount_minor: z.number().int().positive(), currency, period: z.enum(["weekly","monthly","yearly"]), starts_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

financeRoutes.get("/finance", (c) => c.json(c.env.agent.services.finance.snapshot()));
financeRoutes.post("/finance/accounts", async (c) => c.json({ account: c.env.agent.services.finance.createAccount(await body(c, accountSchema)) }, 201));
financeRoutes.post("/finance/transactions", async (c) => c.json({ transaction: c.env.agent.services.finance.createTransaction(await body(c, transactionSchema)) }, 201));
financeRoutes.post("/finance/goals", async (c) => c.json({ goal: c.env.agent.services.finance.createGoal(await body(c, goalSchema)) }, 201));
financeRoutes.post("/finance/budgets", async (c) => c.json({ budget: c.env.agent.services.finance.createBudget(await body(c, budgetSchema)) }, 201));

const categorySchema = z.object({ id, name:z.string().trim().min(1).max(80), currency });
const allocationSchema = z.object({ id, category_id:id, month:z.string().regex(/^\\d{4}-\\d{2}$/), amount_minor:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), currency });
const plannedSchema = z.object({
  id, account_id:id.nullable(), kind:z.enum(["income","expense","deposit","withdrawal"]),
  amount_minor:z.number().int().positive().max(Number.MAX_SAFE_INTEGER), currency,
  description:z.string().max(500).default(""), category:z.string().trim().max(80).default("other"),
  due_date:z.string().regex(/^\\d{4}-\\d{2}-\\d{2}$/), frequency:z.enum(["once","weekly","monthly","yearly"]),
  end_date:z.string().regex(/^\\d{4}-\\d{2}-\\d{2}$/).nullable(),
}).refine(v=>!v.end_date||v.end_date>=v.due_date,{path:["end_date"],message:"End date must be on or after the first date."});

financeRoutes.post("/finance/categories", async c => c.json({category:c.env.agent.services.finance.createCategory(await body(c,categorySchema))},201));
financeRoutes.post("/finance/allocations", async c => c.json({allocation:c.env.agent.services.finance.setAllocation(await body(c,allocationSchema))},201));
financeRoutes.post("/finance/planned", async c => c.json({planned_transaction:c.env.agent.services.finance.createPlannedTransaction(await body(c,plannedSchema))},201));
financeRoutes.get("/finance/forecast", c => {
  const months=Math.floor(Math.min(24,Math.max(1,Number(c.req.query("months")||12))));
  const currency=(c.req.query("currency")||"NGN").toUpperCase();
  if(!/^[A-Z]{3}$/.test(currency)) return c.json({error:"Invalid currency"},400);
  const safeNumber=(value:string|undefined)=>{const n=Number(value||0);return Number.isSafeInteger(n)?n:0;};
  return c.json(c.env.agent.services.finance.forecast({
    months,currency,
    incomeDeltaMinor:safeNumber(c.req.query("income_delta_minor")),
    expenseDeltaMinor:safeNumber(c.req.query("expense_delta_minor")),
    goalContributionMinor:safeNumber(c.req.query("goal_contribution_minor")),
  }));
});
