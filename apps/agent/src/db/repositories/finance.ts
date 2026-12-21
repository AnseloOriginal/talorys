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
export type FinanceCategory = { id:string; name:string; currency:string; created_at:string; updated_at:string };
export type FinanceAllocation = { id:string; category_id:string; month:string; amount_minor:number; currency:string; created_at:string; updated_at:string };
export type FinancePlannedTransaction = { id:string; account_id:string|null; kind:"income"|"expense"|"deposit"|"withdrawal"; amount_minor:number; currency:string; description:string; category:string; due_date:string; frequency:"once"|"weekly"|"monthly"|"yearly"; end_date:string|null; enabled:number; created_at:string; updated_at:string };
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
      categories: this.db.all<FinanceCategory>("SELECT * FROM tal_finance_categories ORDER BY name"),
      allocations: this.db.all<FinanceAllocation>("SELECT * FROM tal_finance_allocations ORDER BY month DESC"),
      planned_transactions: this.db.all<FinancePlannedTransaction>("SELECT * FROM tal_finance_planned_transactions ORDER BY due_date"),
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
  createCategory(input: { id:string; name:string; currency:string }) {
    const existing = this.db.one<FinanceCategory>("SELECT * FROM tal_finance_categories WHERE lower(name)=lower(?) AND currency=?", input.name.trim(), input.currency.toUpperCase());
    if (existing) return existing;
    const ts=now();
    this.db.run("INSERT INTO tal_finance_categories (id,name,currency,created_at,updated_at) VALUES (?,?,?,?,?)",input.id,input.name.trim(),input.currency.toUpperCase(),ts,ts);
    return this.db.one<FinanceCategory>("SELECT * FROM tal_finance_categories WHERE id=?",input.id)!;
  }

  setAllocation(input: { id:string; category_id:string; month:string; amount_minor:number; currency:string }) {
    const category=this.db.one<FinanceCategory>("SELECT * FROM tal_finance_categories WHERE id=?",input.category_id);
    if(!category) throw new NotFoundError("Finance category not found");
    if(category.currency!==input.currency.toUpperCase()) throw new ValidationError("Allocation currency must match its category.");
    const ts=now();
    const existing=this.db.one<FinanceAllocation>("SELECT * FROM tal_finance_allocations WHERE category_id=? AND month=? AND currency=?",input.category_id,input.month,input.currency.toUpperCase());
    if(existing) {
      this.db.run("UPDATE tal_finance_allocations SET amount_minor=?,updated_at=? WHERE id=?",input.amount_minor,ts,existing.id);
      return this.db.one<FinanceAllocation>("SELECT * FROM tal_finance_allocations WHERE id=?",existing.id)!;
    }
    this.db.run("INSERT INTO tal_finance_allocations (id,category_id,month,amount_minor,currency,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",input.id,input.category_id,input.month,input.amount_minor,input.currency.toUpperCase(),ts,ts);
    return this.db.one<FinanceAllocation>("SELECT * FROM tal_finance_allocations WHERE id=?",input.id)!;
  }

  createPlannedTransaction(input: { id:string; account_id:string|null; kind:FinancePlannedTransaction["kind"]; amount_minor:number; currency:string; description:string; category:string; due_date:string; frequency:FinancePlannedTransaction["frequency"]; end_date:string|null }) {
    const existing=this.db.one<FinancePlannedTransaction>("SELECT * FROM tal_finance_planned_transactions WHERE id=?",input.id);
    if(existing) return existing;
    if(input.account_id) {
      const account=this.db.one<FinanceAccount>("SELECT * FROM tal_finance_accounts WHERE id=?",input.account_id);
      if(!account) throw new NotFoundError("Finance account not found");
      if(account.currency!==input.currency.toUpperCase()) throw new ValidationError("Planned transaction currency must match its account.");
    }
    const ts=now();
    this.db.run(`INSERT INTO tal_finance_planned_transactions
      (id,account_id,kind,amount_minor,currency,description,category,due_date,frequency,end_date,enabled,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)`,
      input.id,input.account_id,input.kind,input.amount_minor,input.currency.toUpperCase(),input.description.trim(),input.category.trim()||"other",input.due_date,input.frequency,input.end_date,ts,ts);
    return this.db.one<FinancePlannedTransaction>("SELECT * FROM tal_finance_planned_transactions WHERE id=?",input.id)!;
  }

  forecast(options: { months:number; currency:string; incomeDeltaMinor:number; expenseDeltaMinor:number; goalContributionMinor:number }) {
    const currency=options.currency.toUpperCase();
    const today=new Date();
    const todayFloor=new Date(Date.UTC(today.getUTCFullYear(),today.getUTCMonth(),today.getUTCDate()));
    const first=new Date(Date.UTC(today.getUTCFullYear(),today.getUTCMonth(),1));
    const accountRows=this.db.all<{balance_minor:number}>(`SELECT a.opening_balance_minor + COALESCE(SUM(CASE WHEN t.kind IN ('income','deposit') THEN t.amount_minor WHEN t.kind IN ('expense','withdrawal') THEN -t.amount_minor ELSE 0 END),0) AS balance_minor
      FROM tal_finance_accounts a LEFT JOIN tal_finance_transactions t ON t.account_id=a.id AND t.reversed_by IS NULL
      WHERE a.currency=? GROUP BY a.id`,currency);
    let balance=accountRows.reduce((sum,row)=>sum+row.balance_minor,0);
    const planned=this.db.all<FinancePlannedTransaction>("SELECT * FROM tal_finance_planned_transactions WHERE enabled=1 AND currency=?",currency);
    const goals=this.db.all<FinanceGoal>("SELECT * FROM tal_finance_goals WHERE currency=?",currency);
    const points:Array<{month:string;opening_minor:number;income_minor:number;expense_minor:number;net_minor:number;closing_minor:number}>=[];
    for(let index=0;index<options.months;index++){
      const monthDate=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+index,1));
      const month=monthDate.toISOString().slice(0,7);
      const monthEnd=new Date(Date.UTC(monthDate.getUTCFullYear(),monthDate.getUTCMonth()+1,0));
      const opening=balance;
      let income=0,expense=0;
      for(const item of planned){
        const due=new Date(item.due_date+"T00:00:00.000Z");
        const end=item.end_date?new Date(item.end_date+"T23:59:59.999Z"):null;
        if(end && end<monthDate) continue;
        let occurrence=due;
        let guard=0;
        while(occurrence<monthDate && item.frequency!=="once" && guard++<600){
          if(item.frequency==="weekly") occurrence=new Date(occurrence.getTime()+7*86400000);
          else if(item.frequency==="monthly") occurrence=new Date(Date.UTC(occurrence.getUTCFullYear(),occurrence.getUTCMonth()+1,Math.min(occurrence.getUTCDate(),28)));
          else occurrence=new Date(Date.UTC(occurrence.getUTCFullYear()+1,occurrence.getUTCMonth(),Math.min(occurrence.getUTCDate(),28)));
        }
        while(occurrence<=monthEnd && (!end||occurrence<=end) && guard++<700){
          if(occurrence>= (monthDate<todayFloor?todayFloor:monthDate) && (item.frequency!=="once" || occurrence.getTime()===due.getTime())){
            if(item.kind==="income"||item.kind==="deposit") income+=item.amount_minor; else expense+=item.amount_minor;
          }
          if(item.frequency==="once") break;
          if(item.frequency==="weekly") occurrence=new Date(occurrence.getTime()+7*86400000);
          else if(item.frequency==="monthly") occurrence=new Date(Date.UTC(occurrence.getUTCFullYear(),occurrence.getUTCMonth()+1,Math.min(occurrence.getUTCDate(),28)));
          else occurrence=new Date(Date.UTC(occurrence.getUTCFullYear()+1,occurrence.getUTCMonth(),Math.min(occurrence.getUTCDate(),28)));
        }
      }
      income+=options.incomeDeltaMinor;
      expense+=options.expenseDeltaMinor+options.goalContributionMinor+goals.reduce((sum,g)=>sum+g.monthly_contribution_minor,0);
      const net=income-expense;
      balance+=net;
      points.push({month,opening_minor:opening,income_minor:income,expense_minor:expense,net_minor:net,closing_minor:balance});
    }
    const goalProjections=goals.map(goal=>{
      const contribution=goal.monthly_contribution_minor+options.goalContributionMinor;
      const remaining=Math.max(0,goal.target_minor-goal.saved_minor);
      const months=remaining===0?0:contribution>0?Math.ceil(remaining/contribution):null;
      const completion=months===null?null:new Date(Date.UTC(today.getUTCFullYear(),today.getUTCMonth()+months,1)).toISOString().slice(0,10);
      return {id:goal.id,title:goal.title,currency:goal.currency,target_minor:goal.target_minor,saved_minor:goal.saved_minor,monthly_contribution_minor:contribution,months_to_complete:months,projected_completion_date:completion};
    });
    return {currency,months:options.months,starting_balance_minor:accountRows.reduce((sum,row)=>sum+row.balance_minor,0),points,goals:goalProjections,assumptions:{planned_transactions_only:true,scenario_income_delta_minor:options.incomeDeltaMinor,scenario_expense_delta_minor:options.expenseDeltaMinor,scenario_goal_contribution_minor:options.goalContributionMinor}};
  }

}
