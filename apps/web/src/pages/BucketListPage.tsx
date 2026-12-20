import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArrowRight, Check, Circle, Clock3, Plus, Trash2, X } from "lucide-react";
import { api } from "../lib/api";
import { errorMessage } from "../hooks/toast";
import { Button, Input, Select, Textarea, Badge, Spinner, ErrorNotice, EmptyState } from "../components/ui";
import { useToast } from "../hooks/toast";

type Action = "buy" | "do" | "sell" | "learn" | "visit" | "build" | "custom";
type Status = "not_started" | "in_progress" | "completed" | "dropped" | "converted";
interface Item {
  id: string; title: string; action: Action; custom_action: string | null; next_step: string;
  status: Status; target_date: string | null; estimated_cost: number | null; currency: string;
  notes: string; created_at: string; completed_at: string | null; converted_task_id: string | null;
}
const actionLabels: Record<Action,string> = { buy:"Buy",do:"Do",sell:"Sell",learn:"Learn",visit:"Visit",build:"Build",custom:"Custom" };
const statusLabels: Record<Status,string> = { not_started:"Not started",in_progress:"In progress",completed:"Completed",dropped:"Dropped",converted:"Moved to tasks" };
const blank = { title:"",action:"do" as Action,custom_action:"",next_step:"",target_date:"",estimated_cost:"",currency:"NGN",notes:"" };

export default function BucketListPage() {
  const [showForm,setShowForm] = useState(false);
  const [editing,setEditing] = useState<Item | null>(null);
  const [form,setForm] = useState(blank);
  const [filter,setFilter] = useState<"active"|"completed"|"all">("active");
  const qc = useQueryClient();
  const toast = useToast();
  const itemsQuery = useQuery({ queryKey:["bucket-list"], queryFn:()=>api<{items:Item[]}>("/bucket-list").then(r=>r.items) });
  const refresh = () => qc.invalidateQueries({queryKey:["bucket-list"]});
  const save = useMutation({
    mutationFn:()=>api<{item:Item}>(editing?"/bucket-list/"+editing.id:"/bucket-list",{
      method:editing?"PATCH":"POST",
      body:{title:form.title,action:form.action,custom_action:form.action==="custom"?form.custom_action:null,
        next_step:form.next_step,target_date:form.target_date||null,
        estimated_cost:form.estimated_cost===""?null:Number(form.estimated_cost),currency:form.currency,notes:form.notes}
    }),
    onSuccess:()=>{void refresh();setShowForm(false);setEditing(null);setForm(blank);toast("Bucket list item saved");},
    onError:(e)=>toast(errorMessage(e,"Could not save item"),"error")
  });
  const changeStatus = useMutation({mutationFn:({id,status}:{id:string;status:Status})=>api("/bucket-list/"+id,{method:"PATCH",body:{status}}),onSuccess:refresh});
  const convert = useMutation({mutationFn:(id:string)=>api<{task:{id:string}}>("/bucket-list/"+id+"/convert",{method:"POST"}),onSuccess:()=>{void refresh();void qc.invalidateQueries({queryKey:["tasks"]});toast("Added to your tasks");}});
  const remove = useMutation({mutationFn:(id:string)=>api("/bucket-list/"+id,{method:"DELETE"}),onSuccess:refresh});
  const items = itemsQuery.data ?? [];
  const visible = useMemo(()=>items.filter(i=>filter==="all" || (filter==="completed"?i.status==="completed":i.status==="not_started"||i.status==="in_progress")),[items,filter]);
  function openNew(){setEditing(null);setForm(blank);setShowForm(true);}
  function openEdit(item:Item){setEditing(item);setForm({title:item.title,action:item.action,custom_action:item.custom_action??"",next_step:item.next_step,target_date:item.target_date??"",estimated_cost:item.estimated_cost===null?"":String(item.estimated_cost),currency:item.currency,notes:item.notes});setShowForm(true);}
  return <div className="mx-auto w-full max-w-5xl p-4 sm:p-6 lg:p-8">
    <div className="mb-7 flex flex-wrap items-start justify-between gap-4">
      <div><p className="text-xs font-semibold uppercase tracking-wider text-fg-muted">Personal goals</p><h1 className="mt-1 text-2xl font-semibold tracking-tight">Bucket List</h1><p className="mt-1 max-w-xl text-sm text-fg-muted">Things you would love to do, own, experience or accomplish. No pressure to schedule everything today.</p></div>
      <Button onClick={openNew}><Plus className="mr-1 h-4 w-4"/>Add an item</Button>
    </div>
    <div className="mb-5 flex flex-wrap gap-2">
      {(["active","completed","all"] as const).map(f=><button type="button" key={f} onClick={()=>setFilter(f)} className={`rounded-lg px-3 py-2 text-sm font-medium ${filter===f?"bg-accent text-accent-fg":"border border-border text-fg-muted hover:bg-subtle"}`}>{f==="active"?"To pursue":f==="completed"?"Achievements":"Everything"}</button>)}
      <span className="ml-auto self-center text-xs text-fg-muted">{items.filter(i=>i.status==="completed").length} completed · {items.filter(i=>i.status==="in_progress").length} in progress</span>
    </div>
    {showForm && <form className="mb-6 rounded-2xl border border-border bg-surface p-4 sm:p-5" onSubmit={e=>{e.preventDefault();if(form.title.trim())save.mutate();}}>
      <div className="mb-4 flex items-center justify-between"><h2 className="font-semibold">{editing?"Edit item":"Add to your bucket list"}</h2><button type="button" onClick={()=>setShowForm(false)} aria-label="Close"><X className="h-5 w-5"/></button></div>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-medium sm:col-span-2">What would you love to do?<Input required maxLength={200} className="mt-1" placeholder="e.g. Buy a better laptop" value={form.title} onChange={e=>setForm({...form,title:e.target.value})}/></label>
        <label className="text-sm font-medium">Action<Select className="mt-1" value={form.action} onChange={e=>setForm({...form,action:e.target.value as Action})}>{Object.entries(actionLabels).map(([v,l])=><option key={v} value={v}>{l}</option>)}</Select></label>
        {form.action==="custom" && <label className="text-sm font-medium">Custom action<Input required className="mt-1" value={form.custom_action} onChange={e=>setForm({...form,custom_action:e.target.value})} placeholder="e.g. Experience"/></label>}
        <label className="text-sm font-medium sm:col-span-2">Next step<Input className="mt-1" value={form.next_step} onChange={e=>setForm({...form,next_step:e.target.value})} placeholder="What is the first practical step?"/></label>
        <label className="text-sm font-medium">Target date (optional)<Input type="date" className="mt-1" value={form.target_date} onChange={e=>setForm({...form,target_date:e.target.value})}/></label>
        <div className="grid grid-cols-[1fr_90px] gap-2"><label className="text-sm font-medium">Estimated cost<Input type="number" min="0" step="0.01" className="mt-1" value={form.estimated_cost} onChange={e=>setForm({...form,estimated_cost:e.target.value})} placeholder="Optional"/></label><label className="text-sm font-medium">Currency<Input maxLength={3} className="mt-1 uppercase" value={form.currency} onChange={e=>setForm({...form,currency:e.target.value.toUpperCase()})}/></label></div>
        <label className="text-sm font-medium sm:col-span-2">Notes<Textarea className="mt-1" rows={3} value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})} placeholder="Why does this matter to you? Useful details..."/></label>
      </div>
      <div className="mt-4 flex justify-end gap-2"><Button type="button" variant="secondary" onClick={()=>setShowForm(false)}>Cancel</Button><Button type="submit" loading={save.isPending} disabled={!form.title.trim()}>Save item</Button></div>
    </form>}
    {itemsQuery.isLoading?<div className="flex justify-center py-16"><Spinner/></div>:itemsQuery.error?<ErrorNotice error={itemsQuery.error} onRetry={()=>void itemsQuery.refetch()}/>:visible.length===0?<EmptyState icon={<Archive className="h-9 w-9"/>} title={filter==="completed"?"No achievements yet":"Your list is waiting"}>Add the things you would love to do. They can stay here until you are ready to take action.</EmptyState>:<div className="grid gap-3 md:grid-cols-2">
      {visible.map(item=><article key={item.id} className="rounded-xl border border-border bg-surface p-4">
        <div className="flex items-start gap-3"><div className="mt-0.5 rounded-lg bg-subtle p-2"><Circle className="h-4 w-4 text-fg-muted"/></div><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><Badge>{item.action==="custom"?item.custom_action:actionLabels[item.action]}</Badge><span className="text-xs text-fg-muted">{statusLabels[item.status]}</span></div><h3 className="mt-2 font-semibold">{item.title}</h3>{item.next_step&&<p className="mt-2 text-sm text-fg-muted"><span className="font-medium text-fg">Next:</span> {item.next_step}</p>}
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-subtle">{item.target_date&&<span>Target {item.target_date}</span>}{item.estimated_cost!==null&&<span>{item.currency} {item.estimated_cost.toLocaleString()}</span>}</div>{item.notes&&<p className="mt-2 whitespace-pre-wrap text-xs text-fg-subtle">{item.notes}</p>}
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border pt-3">
            {item.status!=="completed"&&item.status!=="dropped"&&item.status!=="converted"&&<Button size="sm" variant="secondary" onClick={()=>changeStatus.mutate({id:item.id,status:item.status==="not_started"?"in_progress":"completed"})}>{item.status==="not_started"?<><Clock3 className="mr-1 h-3.5 w-3.5"/>Start</>:<><Check className="mr-1 h-3.5 w-3.5"/>Complete</>}</Button>}
            {item.status!=="completed"&&item.status!=="converted"&&<Button size="sm" onClick={()=>convert.mutate(item.id)}><ArrowRight className="mr-1 h-3.5 w-3.5"/>Turn into task</Button>}{item.status!=="dropped"&&item.status!=="completed"&&item.status!=="converted"&&<Button size="sm" variant="ghost" onClick={()=>changeStatus.mutate({id:item.id,status:"dropped"})}>Drop</Button>}
            <Button size="sm" variant="ghost" onClick={()=>openEdit(item)}>Edit</Button>
            <Button size="sm" variant="ghost" onClick={()=>{if(confirm("Delete this bucket list item?"))remove.mutate(item.id)}}><Trash2 className="h-3.5 w-3.5"/></Button>
          </div>
        </div></div>
      </article>)}
    </div>}
  </div>;
}
