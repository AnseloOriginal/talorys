import { type Database, now } from "../database";
import { NotFoundError, ValidationError } from "../../api/errors";

export type FinanceAccount = {
  id: string; name: string; kind: "cash" | "bank" | "wallet" | "other";
  currency: string; opening_balance_minor: number; balance_minor: number;
  created_at: string; updated_at: string;
};
export type FinanceTransaction = {
  id: string; account_id: string; kind: "income" | "expense" | "deposit" | "withdrawal";
  amount_minor: number; currency: string; description: string; category: string;
  occurred_at: string; created_at: string; reversed_by: string | null;
};
export type FinanceGoal = {
  id: string; title: string; target_minor: number; currency: string; saved_minor: number;
  monthly_contribution_minor: number; target_date: string | null; linked_bucket_item_id: string | null;
  created_at: string; updated_at: string;
};
export type FinanceBudget = {
  id: string; name: string; category: string; amount_minor: number; currency: string;
  period: "weekly" | "monthly" | "yearly"; starts_on: string; created_at: string; updated_at: string;
};

export class FinanceRepository {
  constructor(private readonly db: Database) {}

  snapshot() {
    const accounts = this.db.all<Omit<FinanceAccount, "balance_minor"> & { balance_minor: number }>(
      `SELECT a.*, a.opening_balance_minor + COALESCE(SUM(
        CASE WHEN t.kind IN ('income','deposit') THEN t.amount_minor
             WHEN t.kind IN ('expense','withdrawal') THEN -t.amount_minor ELSE 0 END
      ), 0) AS balance_minor
      FROM tal_finance_accounts a LEFT JOIN tal_finance_transactions t ON t.account_id = a.id AND t.reversed_by IS NULL
      GROUP BY a.id ORDER BY a.created_at`);
    return {
      accounts,
      transactions: this.db.all<FinanceTransaction>("SELECT * FROM tal_finance_transactions ORDER BY occurred_at DESC, created_at DESC LIMIT 500"),
      goals: this.db.all<FinanceGoal>("SELECT * FROM tal_finance_goals ORDER BY updated_at DESC"),
      budgets: this.db.all<FinanceBudget>("SELECT * FROM tal_finance_budgets ORDER BY starts_on DESC"),
    };
  }

  createAccount(input: { id: string; name: string; kind: FinanceAccount["kind"]; currency: string; opening_balance_minor: number }) {
    const existing = this.db.one<FinanceAccount>("SELECT * FROM tal_finance_accounts WHERE id = ?", input.id);
    if (existing) return existing;
    const ts = now();
    this.db.run("INSERT INTO tal_finance_accounts (id,name,kind,currency,opening_balance_minor,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
      input.id, input.name.trim(), input.kind, input.currency.toUpperCase(), input.opening_balance_minor, ts, ts);
    return this.db.one<FinanceAccount>("SELECT * FROM tal_finance_accounts WHERE id = ?", input.id)!;
  }

  createTransaction(input: Omit<FinanceTransaction, "created_at" | "reversed_by">) {
    const existing = this.db.one<FinanceTransaction>("SELECT * FROM tal_finance_transactions WHERE id = ?", input.id);
    if (existing) return existing;
    const account = this.db.one<FinanceAccount>("SELECT * FROM tal_finance_accounts WHERE id = ?", input.account_id);
    if (!account) throw new NotFoundError("Finance account not found");
    if (account.currency !== input.currency.toUpperCase()) throw new ValidationError("Transaction currency must match the account currency.");
    const ts = now();
    this.db.run(`INSERT INTO tal_finance_transactions
      (id,account_id,kind,amount_minor,currency,description,category,occurred_at,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`,
      input.id,input.account_id,input.kind,input.amount_minor,input.currency.toUpperCase(),input.description.trim(),
      input.category.trim() || "other",new Date(input.occurred_at).toISOString(),ts);
    return this.db.one<FinanceTransaction>("SELECT * FROM tal_finance_transactions WHERE id = ?", input.id)!;
  }

  createGoal(input: { id: string; title: string; target_minor: number; currency: string; saved_minor: number; monthly_contribution_minor: number; target_date: string | null; linked_bucket_item_id: string | null }) {
    const existing = this.db.one<FinanceGoal>("SELECT * FROM tal_finance_goals WHERE id = ?", input.id);
    if (existing) return existing;
    const ts = now();
    this.db.run(`INSERT INTO tal_finance_goals
      (id,title,target_minor,currency,saved_minor,monthly_contribution_minor,target_date,linked_bucket_item_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`,
      input.id,input.title.trim(),input.target_minor,input.currency.toUpperCase(),input.saved_minor,
      input.monthly_contribution_minor,input.target_date,input.linked_bucket_item_id,ts,ts);
    return this.db.one<FinanceGoal>("SELECT * FROM tal_finance_goals WHERE id = ?", input.id)!;
  }

  createBudget(input: { id: string; name: string; category: string; amount_minor: number; currency: string; period: FinanceBudget["period"]; starts_on: string }) {
    const existing = this.db.one<FinanceBudget>("SELECT * FROM tal_finance_budgets WHERE id = ?", input.id);
    if (existing) return existing;
    const ts = now();
    this.db.run(`INSERT INTO tal_finance_budgets
      (id,name,category,amount_minor,currency,period,starts_on,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
      input.id,input.name.trim(),input.category.trim() || "general",input.amount_minor,input.currency.toUpperCase(),input.period,input.starts_on,ts,ts);
    return this.db.one<FinanceBudget>("SELECT * FROM tal_finance_budgets WHERE id = ?", input.id)!;
  }
}
