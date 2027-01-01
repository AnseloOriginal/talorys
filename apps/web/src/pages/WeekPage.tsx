import { useState, type DragEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { WEEKDAYS, type WeekPlan } from "@talorys/shared";
import { X } from "lucide-react";
import { Button, ErrorNotice, PageHeader, Spinner } from "../components/ui";
import { useProjects, useSettings } from "../hooks/queries";
import { api } from "../lib/api";
import { cn } from "../lib/utils";

type Day = (typeof WEEKDAYS)[number];
type Slot = { kind: "anchor" } | { kind: "core" | "extra"; day: Day };
type Held = { id: string; from?: Slot };
const NAMES: Record<Day, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };
const KEY = ["week-plan"];

function remove(week: WeekPlan, id: string, slot: Slot) {
  if (slot.kind === "anchor") week.anchors = week.anchors.filter((x) => x !== id);
  else if (slot.kind === "core") week.days[slot.day].core = null;
  else week.days[slot.day].extras = week.days[slot.day].extras.filter((x) => x !== id);
}

/** Moves or adds a project. Dragging one core project onto another swaps them. */
function place(current: WeekPlan, { id, from }: Held, to: Slot): WeekPlan {
  const week = structuredClone(current);
  const displaced = to.kind === "core" ? week.days[to.day].core : null;
  if (from) remove(week, id, from);
  if (to.kind === "anchor") {
    if (!week.anchors.includes(id)) week.anchors.push(id);
    // A daily project already appears every day.
    for (const day of WEEKDAYS) {
      remove(week, id, { kind: "extra", day });
      if (week.days[day].core === id) week.days[day].core = null;
    }
  } else if (!week.anchors.includes(id)) {
    const slot = week.days[to.day];
    slot.extras = slot.extras.filter((x) => x !== id);
    if (to.kind === "core") {
      slot.core = id;
      if (from?.kind === "core" && displaced && displaced !== id) week.days[from.day].core = displaced;
    } else if (slot.core !== id) slot.extras.push(id);
  } else return current;
  return week;
}

export default function WeekPage() {
  const client = useQueryClient();
  const projects = useProjects();
  const settings = useSettings();
  const plan = useQuery({ queryKey: KEY, queryFn: () => api<{ week: WeekPlan }>("/productivity/week").then((r) => r.week) });
  const save = useMutation({
    scope: { id: "week-plan" },
    mutationFn: (week: WeekPlan) => api("/productivity/week", { method: "PUT", body: week }),
    onSuccess: () => { client.removeQueries({ queryKey: ["week-day"] }); client.removeQueries({ queryKey: ["daily-plan"] }); },
    onError: () => void client.invalidateQueries({ queryKey: KEY }),
  });
  const schedule = settings.data?.workSchedule;
  const toggleDay = useMutation({
    mutationFn: (day: Day) => api("/availability", { method: "PATCH", body: { schedule: { ...schedule!, days: { ...schedule!.days, [day]: { ...schedule!.days[day], enabled: !schedule!.days[day].enabled } } } } }),
    onSuccess: () => client.invalidateQueries(),
  });
  const [held, setHeld] = useState<Held | null>(null);

  const error = plan.error ?? projects.error ?? settings.error;
  if (error) return <div className="p-6"><ErrorNotice error={error} onRetry={() => void client.invalidateQueries()} /></div>;
  const week = plan.data;
  if (!week || !projects.data || !schedule) return <div className="flex justify-center py-16"><Spinner /></div>;
  const name = (id: string) => projects.data.find((p) => p.id === id)?.name ?? "Unknown project";

  const update = (next: WeekPlan) => { client.setQueryData(KEY, next); save.mutate(next); };
  const drop = (item: Held, to: Slot) => { update(place(week, item, to)); setHeld(null); };
  const drag = (item: Held) => ({
    draggable: true,
    onDragStart: (e: DragEvent) => e.dataTransfer.setData("text/talorys", JSON.stringify(item)),
  });
  const target = (to: Slot) => ({
    onDragOver: (e: DragEvent) => e.preventDefault(),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const raw = e.dataTransfer.getData("text/talorys");
      if (raw) drop(JSON.parse(raw) as Held, to);
    },
  });

  const chip = (id: string, from: Slot) => (
    <div key={id} {...drag({ id, from })} className="flex cursor-grab items-center gap-1 rounded-md bg-accent-soft px-2 py-1.5 text-sm">
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{name(id)}</span>
      <button type="button" aria-label={`Remove ${name(id)}`} onClick={() => { const next = structuredClone(week); remove(next, id, from); update(next); }}><X className="h-3.5 w-3.5" /></button>
    </div>
  );
  const addHere = (to: Slot, label: string) => (
    <button type="button" disabled={!held} onClick={() => held && drop(held, to)} className={cn("w-full rounded-md border border-dashed border-border px-2 py-1.5 text-xs text-fg-subtle", held && "border-accent text-accent")}>{label}</button>
  );

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-8 md:px-8">
      <PageHeader title="Week board" description="Drag a project onto a day, or select it and then choose a slot." />
      <div className="mb-4 flex flex-wrap gap-2">
        {projects.data.filter((p) => p.status === "active").map((p) => (
          <Button key={p.id} size="sm" variant={held?.id === p.id ? "primary" : "outline"} aria-pressed={held?.id === p.id} {...drag({ id: p.id })} onClick={() => setHeld(held?.id === p.id ? null : { id: p.id })}>{p.name}</Button>
        ))}
        {!projects.data.length && <p className="text-sm text-fg-muted">Create a project first, then plan your week here.</p>}
      </div>
      {save.isError && <ErrorNotice error={save.error} />}
      {toggleDay.isError && <ErrorNotice error={toggleDay.error} />}
      <section {...target({ kind: "anchor" })} className="mb-4 rounded-xl border border-border bg-surface p-3">
        <h2 className="mb-2 text-sm font-semibold">Every open day</h2>
        <div className="flex flex-wrap gap-2">{week.anchors.map((id) => chip(id, { kind: "anchor" }))}<div className="w-40">{addHere({ kind: "anchor" }, "Add daily project")}</div></div>
      </section>
      <div className="grid gap-3 md:grid-cols-4 xl:grid-cols-7">
        {WEEKDAYS.map((day) => {
          const open = schedule.days[day].enabled;
          const slot = week.days[day];
          const isToday = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: settings.data!.timezone }).format(new Date()).toLowerCase() === day;
          return (
            <section key={day} aria-label={NAMES[day]} className={cn("space-y-2 rounded-xl border border-border p-3", open ? "bg-surface" : "bg-subtle", isToday && "border-accent border-2")}>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">{NAMES[day]}{isToday && <span className="ml-1 text-xs font-normal text-accent">today</span>}</h2>
                <button type="button" disabled={toggleDay.isPending} onClick={() => toggleDay.mutate(day)} className="text-xs text-accent hover:underline">{open ? "Close" : "Open"}</button>
              </div>
              {!open ? <p className="py-6 text-center text-sm text-fg-muted">Day off</p> : <>
                <div {...target({ kind: "core", day })} className="space-y-1">
                  <h3 className="text-xs text-fg-muted">Core project</h3>
                  {slot.core ? chip(slot.core, { kind: "core", day }) : null}
                  {(!slot.core || held) && addHere({ kind: "core", day }, slot.core ? "Replace core" : "Set core")}
                </div>
                <div {...target({ kind: "extra", day })} className="space-y-1">
                  <h3 className="text-xs text-fg-muted">Extras</h3>
                  {slot.extras.map((id) => chip(id, { kind: "extra", day }))}
                  {addHere({ kind: "extra", day }, "Add extra")}
                </div>
              </>}
            </section>
          );
        })}
      </div>
    </div>
  );
}
