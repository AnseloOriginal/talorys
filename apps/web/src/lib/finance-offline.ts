import { api } from "./api";
import { getMeta, setMeta } from "./local-store";

export type FinanceQueuedWrite = { path: string; body: Record<string, unknown> };
export type FinanceLocalSnapshot = {
  accounts: { id: string; balance_minor: number; [key: string]: unknown }[];
  transactions: { id: string; [key: string]: unknown }[];
  goals: { id: string; [key: string]: unknown }[];
  budgets: { id: string; [key: string]: unknown }[];
  categories: { id:string; [key:string]:unknown }[];
  allocations: { id:string; category_id:string; month:string; currency:string; amount_minor:number; [key:string]:unknown }[];
  planned_transactions: { id:string; currency:string; [key:string]:unknown }[];
};

const emptySnapshot = (): FinanceLocalSnapshot => ({ accounts: [], transactions: [], goals: [], budgets: [], categories: [], allocations: [], planned_transactions: [] });

export async function queueFinanceWrite(path: string, body: Record<string, unknown>): Promise<void> {
  const queue = await getMeta<FinanceQueuedWrite[]>("finance-outbox") ?? [];
  // The same client-generated ID can be queued again after a retry without creating a second local entry.
  if (!queue.some((item) => item.body.id === body.id)) {
    queue.push({ path, body });
    await setMeta("finance-outbox", queue);
  }
  const snapshot = { ...emptySnapshot(), ...(await getMeta<FinanceLocalSnapshot>("finance-snapshot") ?? {}) };
  const id = String(body.id);
  if (path.endsWith("/accounts") && !snapshot.accounts.some((item) => item.id === id)) {
    snapshot.accounts.unshift({ ...body, balance_minor: Number(body.opening_balance_minor ?? 0) } as FinanceLocalSnapshot["accounts"][number]);
  }
  if (path.endsWith("/transactions") && !snapshot.transactions.some((item) => item.id === id)) {
    snapshot.transactions.unshift(body as FinanceLocalSnapshot["transactions"][number]);
    const account = snapshot.accounts.find((item) => item.id === body.account_id);
    if (account) {
      const amount = Number(body.amount_minor ?? 0);
      account.balance_minor += body.kind === "income" || body.kind === "deposit" ? amount : -amount;
    }
  }
  if (path.endsWith("/goals") && !snapshot.goals.some((item) => item.id === id)) snapshot.goals.unshift(body as FinanceLocalSnapshot["goals"][number]);
  if (path.endsWith("/budgets") && !snapshot.budgets.some((item) => item.id === id)) snapshot.budgets.unshift(body as FinanceLocalSnapshot["budgets"][number]);
  if (path.endsWith("/categories") && !snapshot.categories.some((item) => item.id === id)) snapshot.categories.unshift(body as FinanceLocalSnapshot["categories"][number]);
  if (path.endsWith("/allocations")) { const existing=snapshot.allocations.find((item)=>item.category_id===body.category_id&&item.month===body.month&&item.currency===body.currency); if(existing) existing.amount_minor=Number(body.amount_minor??0); else snapshot.allocations.unshift(body as FinanceLocalSnapshot["allocations"][number]); }
  if (path.endsWith("/planned") && !snapshot.planned_transactions.some((item) => item.id === id)) snapshot.planned_transactions.unshift(body as FinanceLocalSnapshot["planned_transactions"][number]);
  await setMeta("finance-snapshot", snapshot);
}

export async function flushFinanceOutbox(): Promise<void> {
  if (typeof navigator !== "undefined" && !navigator.onLine) return;
  const queue = await getMeta<FinanceQueuedWrite[]>("finance-outbox") ?? [];
  let acknowledged = 0;
  for (const item of queue) {
    await api(item.path, { method: "POST", body: item.body });
    acknowledged += 1;
    // Persist progress after every acknowledgement; a later failure must not replay the whole queue.
    await setMeta("finance-outbox", queue.slice(acknowledged));
  }
  if (acknowledged) { const snapshot=await api<FinanceLocalSnapshot>("/finance"); await setMeta("finance-snapshot",{...snapshot,categories:snapshot.categories??[],allocations:snapshot.allocations??[],planned_transactions:snapshot.planned_transactions??[]}); }
}
