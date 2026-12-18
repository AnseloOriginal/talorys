import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DailyPlan } from "@talorys/shared";
import { CalendarClock, Clock3, RefreshCw, Sparkles, ThumbsDown, ThumbsUp } from "lucide-react";
import { Badge, Button, EmptyState, ErrorNotice, PageHeader, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { useTimezone } from "../hooks/queries";

function localDate(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const value = (key: string) => parts.find((part) => part.type === key)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? `${hours}h ${rest}m` : `${rest}m`;
}

export default function PlannerPage() {
  const timezone = useTimezone();
  const today = localDate(new Date(), timezone);
  const [date, setDate] = useState(today);
  const queryClient = useQueryClient();
  const queryKey = ["daily-plan", date];
  const plan = useQuery({
    queryKey,
    queryFn: () => api<{ plan: DailyPlan | null }>(`/productivity/plan?date=${date}`).then((r) => r.plan),
  });
  const generate = useMutation({
    mutationFn: () => api<{ plan: DailyPlan }>("/productivity/plan/generate", { method: "POST", body: { date } }),
    onSuccess: (result) => queryClient.setQueryData(queryKey, result.plan),
  });

  const feedback = useMutation({
    mutationFn: (input: { task_id: string; outcome: "accepted" | "deferred" }) =>
      api<{ feedback: Record<string, "accepted" | "deferred"> }>("/productivity/plan/feedback", {
        method: "POST",
        body: { date, ...input },
      }),
    onSuccess: (result, input) => {
      queryClient.setQueryData<DailyPlan | null>(queryKey, (current) =>
        current ? { ...current, feedback: result.feedback } : current,
      );
      if (input.outcome === "deferred") generate.mutate();
    },
  });

  const data = plan.data;
  const title = date === today ? "Today" : date === shiftDate(today, 1) ? "Tomorrow" : date;
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8 md:px-8">
      <PageHeader title="Daily planner" description={`A realistic plan built around your available hours in ${timezone}.`} />
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <Button size="sm" variant={date === today ? "primary" : "outline"} onClick={() => setDate(today)}>Today</Button>
        <Button size="sm" variant={date === shiftDate(today, 1) ? "primary" : "outline"} onClick={() => setDate(shiftDate(today, 1))}>Tomorrow</Button>
        <label className="ml-auto">
          <span className="sr-only">Choose date</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="h-9 rounded-lg border border-border bg-surface px-3 text-sm" />
        </label>
      </div>

      {plan.isError ? <ErrorNotice error={plan.error} onRetry={() => void plan.refetch()} /> : plan.isLoading ? (
        <div className="flex justify-center py-16"><Spinner /></div>
      ) : !data ? (
        <EmptyState icon={<CalendarClock className="h-8 w-8" />} title={`No plan for ${title.toLowerCase()} yet`}>
          Generate a plan using your open tasks, weekly availability and learned task durations.
          <div className="mt-4"><Button onClick={() => generate.mutate()} loading={generate.isPending}><Sparkles className="h-4 w-4" /> Generate plan</Button></div>
        </EmptyState>
      ) : (
        <>
          <section className="mb-5 rounded-xl border border-border bg-surface p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">{title}'s work plan</h2>
                <p className="mt-1 text-xs text-fg-muted">Generated {new Date(data.generated_at).toLocaleString()} · {data.strategy === "ai" ? `${data.provider} · ${data.model}` : "Deterministic fallback"}</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => generate.mutate()} loading={generate.isPending}>
                <RefreshCw className="h-4 w-4" /> Replan
              </Button>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Summary label="Tasks planned" value={String(data.items.length)} />
              <Summary label="Planned focus time" value={formatMinutes(data.planned_minutes)} />
              <Summary label="Available capacity" value={formatMinutes(data.available_minutes)} />
            </div>
            <div className="mt-4 h-2 overflow-hidden rounded-full bg-surface-tertiary">
              <div className="h-full rounded-full bg-success" style={{ width: `${data.available_minutes > 0 ? Math.min(100, data.planned_minutes / data.available_minutes * 100) : 0}%` }} />
            </div>
          </section>

          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(16rem,1fr)]">
            <section className="overflow-hidden rounded-xl border border-border bg-surface">
              <div className="border-b border-border px-4 py-3">
                <h2 className="text-sm font-semibold">Prioritized schedule</h2>
                <p className="mt-0.5 text-xs text-fg-muted">Time blocks respect your working windows and recurring breaks.</p>
              </div>
              {!data.items.length ? <p className="p-6 text-center text-sm text-fg-muted">No tasks fit the available capacity for this date.</p> : (
                <ol className="divide-y divide-border">
                  {data.items.map((item, index) => (
                    <li key={item.task_id} className="flex gap-3 px-4 py-4">
                      <div className="flex w-16 shrink-0 flex-col items-center gap-1 text-center">
                        <span className="text-xs font-semibold tabular-nums">{item.start_local}</span>
                        <span className="h-5 w-px bg-border" />
                        <span className="text-xs tabular-nums text-fg-muted">{item.end_local}</span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs text-fg-subtle">{index + 1}</span>
                          <h3 className="text-sm font-medium">{item.title}</h3>
                        </div>
                        <p className="mt-1 text-xs text-fg-muted">{item.project_name ?? "Standalone task"}{item.milestone_name ? ` · ${item.milestone_name}` : ""}</p>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <Badge>{item.priority}</Badge>
                          <span className="inline-flex items-center gap-1 text-xs text-fg-subtle"><Clock3 className="h-3 w-3" />{formatMinutes(item.estimated_minutes)}</span>
                          <span className="text-xs text-fg-subtle">{item.estimate_source === "observed_history" ? "Learned from activity" : item.estimate_source === "task_estimate" ? "Task estimate" : "Initial estimate"}</span>
                        </div>
                        {item.rationale && <p className="mt-2 text-xs leading-5 text-fg-muted">{item.rationale}</p>}
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <Button size="sm" variant={data.feedback?.[item.task_id] === "accepted" ? "primary" : "outline"} disabled={feedback.isPending || generate.isPending || data.feedback?.[item.task_id] === "accepted"} onClick={() => feedback.mutate({ task_id: item.task_id, outcome: "accepted" })}>
                            <ThumbsUp className="h-3.5 w-3.5" /> Useful
                          </Button>
                          <Button size="sm" variant={data.feedback?.[item.task_id] === "deferred" ? "primary" : "outline"} disabled={feedback.isPending || generate.isPending || data.feedback?.[item.task_id] === "deferred"} onClick={() => feedback.mutate({ task_id: item.task_id, outcome: "deferred" })}>
                            <ThumbsDown className="h-3.5 w-3.5" /> Not today
                          </Button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            <section className="overflow-hidden rounded-xl border border-border bg-surface">
              <div className="border-b border-border px-4 py-3">
                <h2 className="text-sm font-semibold">Not scheduled</h2>
                <p className="mt-0.5 text-xs text-fg-muted">These tasks remain open; they weren't forced into the day.</p>
              </div>
              {!data.overflow.length ? <p className="p-5 text-center text-sm text-fg-muted">No overflow. Your selected work fits the schedule.</p> : (
                <ul className="divide-y divide-border">
                  {data.overflow.slice(0, 30).map((item) => (
                    <li key={item.task_id} className="px-4 py-3">
                      <p className="text-sm font-medium">{item.title}</p>
                      <p className="mt-1 text-xs text-fg-muted">{formatMinutes(item.estimated_minutes)} · {item.reason}</p>
                      {data.feedback?.[item.task_id] === "deferred" && (
                        <Button size="sm" variant="outline" className="mt-2" disabled={feedback.isPending || generate.isPending} onClick={() => feedback.mutate({ task_id: item.task_id, outcome: "accepted" })}>
                          Keep in plan
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}

function Summary({ label, value }: { label: string; value: string }) {
  return <div className="rounded-lg bg-surface-secondary px-3 py-2"><p className="text-lg font-semibold tabular-nums">{value}</p><p className="text-xs text-fg-muted">{label}</p></div>;
}
