import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { WeekDay, WeekSlot } from "@talorys/shared";
import { CheckCircle2, Circle } from "lucide-react";
import { Link } from "react-router";
import { api } from "../lib/api";
import { cn } from "../lib/utils";
import { ErrorNotice } from "./ui";

export function useWeekDay(date: string) {
  return useQuery({
    queryKey: ["week-day", date],
    queryFn: () => api<{ day: WeekDay }>(`/productivity/week/day?date=${date}`).then((r) => r.day),
    enabled: !!date,
    staleTime: 0,
  });
}

const ROLES = { core: "Core project", daily: "Every day", extra: "Extra" };

export function WeekToday({ date, day, onComplete }: { date: string; day: WeekDay; onComplete: (taskId: string) => void }) {
  const client = useQueryClient();
  const tick = useMutation({
    mutationFn: (slot: WeekSlot) => api("/productivity/week/done", { method: "PUT", body: { date, project_id: slot.project_id, done: !slot.done } }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["week-day"] }),
  });
  const order = { core: 0, daily: 1, extra: 2 };
  return (
    <section aria-label="Today's projects" className="space-y-3">
      {tick.isError && <ErrorNotice error={tick.error} />}
      {day.closed ? <p className="rounded-xl border border-border bg-surface p-6 text-center text-sm">Day off. Nothing is scheduled.</p>
        : !day.slots.length && <p className="rounded-xl border border-border bg-surface p-6 text-center text-sm">No projects for today. <Link to="/week" className="text-accent hover:underline">Plan your week</Link></p>}
      {[...day.slots].sort((a, b) => order[a.role] - order[b.role]).map((slot) => (
        <article key={slot.project_id} className={cn("rounded-xl border border-border bg-surface p-4", slot.role === "core" && "border-accent bg-accent-soft p-5")}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs text-fg-muted">{ROLES[slot.role]}</p>
              <h2 className={cn("font-semibold", slot.role === "core" && "text-xl")}><Link to={`/projects/${slot.project_id}`}>{slot.name}</Link></h2>
              {slot.milestone && <p className="text-xs text-fg-muted">Milestone: {slot.milestone}</p>}
            </div>
            {slot.role === "daily" && <button type="button" aria-pressed={slot.done} disabled={tick.isPending} onClick={() => tick.mutate(slot)} className="flex items-center gap-1.5 text-xs text-accent">
              {slot.done ? <CheckCircle2 className="h-5 w-5" /> : <Circle className="h-5 w-5" />}{slot.done ? "Done today" : "Mark done"}
            </button>}
          </div>
          <ul className="mt-2 space-y-1.5">
            {slot.tasks.map((task) => <li key={task.id} className="flex items-start gap-2 text-sm">
              <button type="button" aria-label={`Complete ${task.title}`} onClick={() => onComplete(task.id)}><Circle className="h-4 w-4 text-fg-subtle" /></button>
              <span className="min-w-0 [overflow-wrap:anywhere]">{task.title}{task.overdue && <span className="ml-2 text-xs text-danger">Overdue</span>}</span>
            </li>)}
          </ul>
          {slot.open_tasks > slot.tasks.length && <p className="mt-2 text-xs text-fg-subtle">{slot.open_tasks - slot.tasks.length} more open</p>}
        </article>
      ))}
      {day.other_overdue.length > 0 && <details className="rounded-xl border border-border bg-surface px-4 py-3 text-sm">
        <summary>{day.other_overdue.length} overdue outside today's projects</summary>
        <ul className="mt-2 space-y-1 text-fg-muted">{day.other_overdue.map((task) => <li key={task.id}><Link to={`/tasks?view=overdue&task=${task.id}`}>{task.title}</Link></li>)}</ul>
      </details>}
    </section>
  );
}
