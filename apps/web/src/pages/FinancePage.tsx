import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { getMeta, setMeta } from "../lib/local-store";
import { Button, Input, Select } from "../components/ui";
import { errorMessage, useToast } from "../hooks/toast";

type Account = { id:string; name:string; kind:"cash"|"bank"|"wallet"|"other"; currency:string; opening_balance_minor:number; balance_minor:number };
type Transaction = { id:string; account_id:string; kind:string; amount_minor:number; currency:string; description:string; category:string; occurred_at:string };
type Goal = { id:string; title:string; target_minor:number; saved_minor:number; currency:string; monthly_contribution_minor:number; target_date:string|null };
type Budget = { id:string; name:string; category:string; amount_minor:number; currency:string; period:string; starts_on:string };
type Snapshot = { accounts:Account[]; transactions:Transaction[]; goals:Goal[]; budgets:Budget[] };
type Queued = { path:string; body:Record<string,unknown> };
const blank = { name:"",kind:"bank" as Account["kind"],currency:"NGN",opening:"" };
const money = (minor:number,currency:string) => new Intl.NumberFormat(undefined,{style:"currency",currency}).format(minor/100);
const uid = () => crypto.randomUUID();

async function load():Promise<Snapshot> {
  const cached = await getMeta<Snapshot>("finance-snapshot");
  try {
    const data = await api<Snapshot>("/finance");
    await setMeta("finance-snapshot",data);
    return data;
  } catch (error) {
    if (!cached) throw error;
    return cached;
  }
}
async function saveOffline(path:string, body:Record<string,unknown>) {
  const queue = await getMeta<Queued[]>("finance-outbox") ?? [];
  queue.push({path,body});
  await setMeta("finance-outbox",queue);
  const snapshot = await getMeta<Snapshot>("finance-snapshot") ?? {accounts:[],transactions:[],goals:[],budgets:[]};
  if (path.endsWith("/accounts")) snapshot.accounts.unshift({...body,balance_minor:body.opening_balance_minor} as Account);
  if (path.endsWith("/transactions")) snapshot.transactions.unshift(body as Transaction);
  if (path.endsWith("/goals")) snapshot.goals.unshift(body as Goal);
  if (path.endsWith("/budgets")) snapshot.budgets.unshift(body as Budget);
  await setMeta("finance-snapshot",snapshot);
}
async function send(path:string, body:Record<string,unknown>) {
  if (typeof navigator !== "undefined" && !navigator.onLine) return saveOffline(path,body);
  try { await api(path,{method:"POST",body}); }
  catch (error) {
    if (error instanceof TypeError || (error instanceof Error && error.name === "NetworkError")) return saveOffline(path,body);
    throw error;
  }
}
async function syncQueued() {
  if (typeof navigator !== "undefined" && !navigator.onLine) return;
  const queue = await getMeta<Queued[]>("finance-outbox") ?? [];
  const sent:Queued[] = [];
  for (const item of queue) { await api(item.path,{method:"POST",body:item.body}); sent.push(item); }
  await setMeta("finance-outbox",queue.slice(sent.length));
  if (sent.length) await setMeta("finance-snapshot",await api<Snapshot>("/finance"));
}

export default function FinancePage() {
  const qc=useQueryClient(), toast=useToast();
  const [tab,setTab]=useState<"overview"|"transactions"|"goals"|"budgets">("overview");
  const [account,setAccount]=useState(blank);
  const [transaction,setTransaction]=useState({account_id:"",kind:"expense",amount:"",description:"",category:"general",occurred_at:new Date().toISOString().slice(0,10)});
  const [goal,setGoal]=useState({title:"",target:"",saved:"",monthly:"",target_date:""});
  const [budget,setBudget]=useState({name:"",category:"general",amount:"",period:"monthly" as "weekly"|"monthly"|"yearly"});
  const query=useQuery({queryKey:["finance"],queryFn:load,refetchOnWindowFocus:true});
  const data=query.data ?? {accounts:[],transactions:[],goals:[],budgets:[]};
  const queued=useQuery({queryKey:["finance-outbox-count"],queryFn:async()=>(await getMeta<Queued[]>("finance-outbox")??[]).length,refetchInterval:5000});
  useEffect(()=>{const online=()=>{void syncQueued().then(()=>{void qc.invalidateQueries({queryKey:["finance"]});void qc.invalidateQueries({queryKey:["finance-outbox-count"]});}).catch(()=>{});};window.addEventListener("online",online);return()=>window.removeEventListener("online",online);},[qc]);
  const create=useMutation({mutationFn:({path,body}:{path:string;body:Record<string,unknown>})=>send(path,body),onSuccess:()=>{void qc.invalidateQueries({queryKey:["finance"]});void qc.invalidateQueries({queryKey:["finance-outbox-count"]});toast("Saved");},onError:e=>toast(errorMessage(e,"Could not save"),"error")});
  const total=useMemo(()=>data.accounts.reduce((sum,a)=>sum+a.balance_minor,0),[data.accounts]);
  const createAccount=()=>{if(!account.name.trim())return;create.mutate({path:"/finance/accounts",body:{id:uid(),name:account.name,kind:account.kind,currency:account.currency,opening_balance_minor:Math.round(Number(account.opening||0)*100)}});setAccount(blank);};
  const createTransaction=()=>{if(!transaction.account_id||Number(transaction.amount)<=0)return;const a=data.accounts.find(x=>x.id===transaction.account_id);if(!a)return;create.mutate({path:"/finance/transactions",body:{id:uid(),account_id:a.id,kind:transaction.kind,amount_minor:Math.round(Number(transaction.amount)*100),currency:a.currency,description:transaction.description,category:transaction.category,occurred_at:new Date(transaction.occurred_at+"T12:00:00").toISOString()}});setTransaction({...transaction,amount:"",description:""});};
  const createGoal=()=>{if(!goal.title.trim()||Number(goal.target)<=0)return;create.mutate({path:"/finance/goals",body:{id:uid(),title:goal.title,target_minor:Math.round(Number(goal.target)*100),saved_minor:Math.round(Number(goal.saved||0)*100),monthly_contribution_minor:Math.round(Number(goal.monthly||0)*100),currency:"NGN",target_date:goal.target_date||null,linked_bucket_item_id:null}});setGoal({title:"",target:"",saved:"",monthly:"",target_date:""});};
  const createBudget=()=>{if(!budget.name.trim()||Number(budget.amount)<=0)return;create.mutate({path:"/finance/budgets",body:{id:uid(),...budget,amount_minor:Math.round(Number(budget.amount)*100),currency:"NGN",starts_on:new Date().toISOString().slice(0,10)}});setBudget({...budget,name:"",amount:""});};
  return <main className="mx-auto w-full max-w-6xl p-4 sm:p-6 lg:p-8">
    <header className="mb-6 flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-wider text-fg-muted">Personal planning</p><h1 className="mt-1 text-2xl font-semibold">Finance</h1><p className="mt-1 text-sm text-fg-muted">Track money, build savings, set spending limits and plan ahead.</p></div><span className="rounded-full border border-border px-3 py-1 text-xs">{queued.data?queued.data+" pending sync":"Synced"}</span></header>
    <section className="mb-6 grid gap-3 sm:grid-cols-3"><div className="rounded-xl border border-border p-4"><p className="text-sm text-fg-muted">Tracked balances</p><p className="mt-2 text-2xl font-semibold">{money(total,data.accounts[0]?.currency??"NGN")}</p></div><div className="rounded-xl border border-border p-4"><p className="text-sm text-fg-muted">Savings goals</p><p className="mt-2 text-2xl font-semibold">{data.goals.length}</p></div><div className="rounded-xl border border-border p-4"><p className="text-sm text-fg-muted">Transactions recorded</p><p className="mt-2 text-2xl font-semibold">{data.transactions.length}</p></div></section>
    <nav className="mb-5 flex flex-wrap gap-2">{(["overview","transactions","goals","budgets"] as const).map(t=><button key={t} onClick={()=>setTab(t)} className={`rounded-lg px-3 py-2 text-sm capitalize ${tab===t?"bg-accent text-accent-fg":"border border-border text-fg-muted"}`}>{t}</button>)}</nav>
    {tab==="overview" && <div className="grid gap-5 lg:grid-cols-2"><section className="rounded-xl border border-border p-4"><h2 className="mb-3 font-semibold">Accounts</h2>{data.accounts.map(a=><div key={a.id} className="flex justify-between border-b border-border py-2 text-sm"><span>{a.name} <span className="text-fg-muted">· {a.kind}</span></span><strong>{money(a.balance_minor,a.currency)}</strong></div>)}{!data.accounts.length&&<p className="text-sm text-fg-muted">Add an account to start tracking.</p>}<div className="mt-4 grid gap-2 sm:grid-cols-2"><Input placeholder="Account name" value={account.name} onChange={e=>setAccount({...account,name:e.target.value})}/><Select value={account.kind} onChange={e=>setAccount({...account,kind:e.target.value as Account["kind"]})}><option value="bank">Bank</option><option value="cash">Cash</option><option value="wallet">Wallet</option><option value="other">Other</option></Select><Input placeholder="Opening balance" type="number" value={account.opening} onChange={e=>setAccount({...account,opening:e.target.value})}/><Input placeholder="Currency (NGN)" value={account.currency} maxLength={3} onChange={e=>setAccount({...account,currency:e.target.value.toUpperCase()})}/><Button onClick={createAccount}>Add account</Button></div></section><section className="rounded-xl border border-border p-4"><h2 className="mb-3 font-semibold">Recent activity</h2>{data.transactions.slice(0,8).map(t=><div key={t.id} className="flex justify-between gap-2 border-b border-border py-2 text-sm"><span>{t.description||t.category}<small className="block text-fg-muted">{t.kind} · {t.occurred_at.slice(0,10)}</small></span><strong>{money(t.amount_minor,t.currency)}</strong></div>)}{!data.transactions.length&&<p className="text-sm text-fg-muted">No transactions yet.</p>}</section></div>}
    {tab==="transactions" && <section className="rounded-xl border border-border p-4"><h2 className="mb-3 font-semibold">Record a transaction</h2><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"><Select value={transaction.account_id} onChange={e=>setTransaction({...transaction,account_id:e.target.value})}><option value="">Choose account</option>{data.accounts.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</Select><Select value={transaction.kind} onChange={e=>setTransaction({...transaction,kind:e.target.value})}><option value="income">Income</option><option value="expense">Expense</option><option value="deposit">Savings deposit</option><option value="withdrawal">Withdrawal</option></Select><Input type="number" min="0.01" placeholder="Amount" value={transaction.amount} onChange={e=>setTransaction({...transaction,amount:e.target.value})}/><Input placeholder="Description" value={transaction.description} onChange={e=>setTransaction({...transaction,description:e.target.value})}/><Input placeholder="Category" value={transaction.category} onChange={e=>setTransaction({...transaction,category:e.target.value})}/><Input type="date" value={transaction.occurred_at} onChange={e=>setTransaction({...transaction,occurred_at:e.target.value})}/><Button disabled={!data.accounts.length} onClick={createTransaction}>Save transaction</Button></div><div className="mt-5">{data.transactions.map(t=><div key={t.id} className="flex justify-between border-b border-border py-2 text-sm"><span>{t.description||t.category}<small className="block text-fg-muted">{t.kind} · {t.occurred_at.slice(0,10)}</small></span><strong>{money(t.amount_minor,t.currency)}</strong></div>)}</div></section>}
    {tab==="goals" && <section className="rounded-xl border border-border p-4"><h2 className="mb-3 font-semibold">Savings goals</h2><div className="grid gap-3 sm:grid-cols-2"><Input placeholder="Goal name" value={goal.title} onChange={e=>setGoal({...goal,title:e.target.value})}/><Input type="number" placeholder="Target (NGN)" value={goal.target} onChange={e=>setGoal({...goal,target:e.target.value})}/><Input type="number" placeholder="Already saved" value={goal.saved} onChange={e=>setGoal({...goal,saved:e.target.value})}/><Input type="number" placeholder="Monthly contribution" value={goal.monthly} onChange={e=>setGoal({...goal,monthly:e.target.value})}/><Input type="date" value={goal.target_date} onChange={e=>setGoal({...goal,target_date:e.target.value})}/><Button onClick={createGoal}>Create goal</Button></div>{data.goals.map(g=>{const months=g.monthly_contribution_minor>0?Math.max(0,Math.ceil((g.target_minor-g.saved_minor)/g.monthly_contribution_minor)):null;return <div key={g.id} className="mt-4 rounded-lg bg-subtle p-3"><div className="flex justify-between gap-3"><strong>{g.title}</strong><span>{money(g.saved_minor,g.currency)} / {money(g.target_minor,g.currency)}</span></div><div className="mt-2 h-2 overflow-hidden rounded-full bg-border"><div className="h-full bg-accent" style={{width:`${Math.min(100,g.saved_minor/g.target_minor*100)}%`}}/></div><p className="mt-2 text-xs text-fg-muted">{months===null?"Add a monthly contribution to estimate completion":months===0?"Target reached":`Estimated completion in ${months} months`}</p></div>})}</section>}
    {tab==="budgets" && <section className="rounded-xl border border-border p-4"><h2 className="mb-3 font-semibold">Budgets</h2><div className="grid gap-3 sm:grid-cols-2"><Input placeholder="Budget name" value={budget.name} onChange={e=>setBudget({...budget,name:e.target.value})}/><Input placeholder="Category" value={budget.category} onChange={e=>setBudget({...budget,category:e.target.value})}/><Input type="number" placeholder="Amount (NGN)" value={budget.amount} onChange={e=>setBudget({...budget,amount:e.target.value})}/><Select value={budget.period} onChange={e=>setBudget({...budget,period:e.target.value as typeof budget.period})}><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="yearly">Yearly</option></Select><Button onClick={createBudget}>Create budget</Button></div>{data.budgets.map(b=><div key={b.id} className="flex justify-between border-b border-border py-3 text-sm"><span>{b.name}<small className="block text-fg-muted">{b.category} · {b.period}</small></span><strong>{money(b.amount_minor,b.currency)}</strong></div>)}</section>}
  </main>;
}
