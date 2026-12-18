import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getZonedParts, zonedTimeToUtc, type ProductivityActivityEvent, type ProductivityReport, type Project, type Task } from "@talorys/shared";
import { Activity, RefreshCw, Unplug } from "lucide-react";
import { Badge, Button, EmptyState, ErrorNotice, Input, PageHeader, Select, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { keys, useTimezone } from "../hooks/queries";

interface ActivityResponse {
  events: ProductivityActivityEvent[];
  pending: number;
}

interface CategorizationResponse {
  processed: number;
  matched: number;
  unallocated: number;
  skipped?: string;
}

function dayString(date: Date, timezone: string): string {
  const parts = getZonedParts(date, timezone);
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function localDayStart(value: string, timezone: string): string {
  const [year, month, day] = value.split("-").map(Number);
  return zonedTimeToUtc(year!, month!, day!, 0, 0, timezone).toISOString();
}

function duration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

function percent(value: number, total: number): number {
  return total > 0 ? Math.max(0, Math.min(100, value / total * 100)) : 0;
}

export default function ReportsPage() {
  const queryClient = useQueryClient();
  const timezone = useTimezone();
  const [from, setFrom] = useState(() => {
    const date = new Date();
    date.setDate(date.getDate() - 6);
    return dayString(date, timezone);
  });
  const [to, setTo] = useState(() => dayString(new Date(), timezone));
  const fromIso = localDayStart(from, timezone);
  const toDate = new Date(`${to}T12:00:00Z`);
  toDate.setUTCDate(toDate.getUTCDate() + 1);
  const toIso = localDayStart(toDate.toISOString().slice(0, 10), timezone);

  const report = useQuery({
    queryKey: ["productivity-report", fromIso, toIso],
    queryFn: () => api<ProductivityReport>(`/productivity/report?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`),
    enabled: !!from && !!to && to > from,
  });
  const unallocated = useQuery({
    queryKey: ["activity-unallocated"],
    queryFn: () => api<ActivityResponse>("/productivity/activity/unallocated"),
    refetchInterval: 60_000,
  });
  const projects = useQuery({
    queryKey: keys.projects,
    queryFn: () => api<{ projects: Project[] }>("/projects").then((r) => r.projects),
  });
  const tasks = useQuery({
    queryKey: keys.tasks,
    queryFn: () => api<{ tasks: Task[] }>("/tasks?status=all&limit=500").then((r) => r.tasks),
  });

  const [assignments, setAssignments] = useState<Record<string, { project_id: string; task_id: string }>>({});
  const [categorizing, setCategorizing] = useState(false);
  const [categorizationMessage, setCategorizationMessage] = useState<string | null>(null);
  const [categorizationError, setCategorizationError] = useState<string | null>(null);
  const assign = async (event: ProductivityActivityEvent) => {
    const selected = assignments[event.id] ?? { project_id: "", task_id: "" };
    await api(`/productivity/activity/${event.id}`, {
      method: "PATCH",
      body: {
        project_id: selected.task_id ? null : selected.project_id || null,
        task_id: selected.task_id || null,
        milestone_id: null,
      },
    });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["activity-unallocated"] }),
      queryClient.invalidateQueries({ queryKey: ["productivity-report"] }),
    ]);
  };
  const ignore = async (event: ProductivityActivityEvent) => {
    await api(`/productivity/activity/${event.id}/ignore`, { method: "POST" });
    await queryClient.invalidateQueries({ queryKey: ["activity-unallocated"] });
    await queryClient.invalidateQueries({ queryKey: ["productivity-report"] });
  };
  const categorize = async () => {
    if (categorizing) return;
    setCategorizing(true);
    setCategorizationMessage(null);
    setCategorizationError(null);
    try {
      const result = await api<CategorizationResponse>("/productivity/activity/categorize", { method: "POST" });
      if (result.skipped) {
        setCategorizationMessage(`Categorization skipped: ${result.skipped}.`);
      } else if (result.processed === 0) {
        setCategorizationMessage("There are no pending activity records to categorize.");
      } else {
        setCategorizationMessage(
          `Processed ${result.processed} record(s): ${result.matched} matched and ${result.unallocated} left unallocated.`,
        );
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["activity-unallocated"] }),
        queryClient.invalidateQueries({ queryKey: ["productivity-report"] }),
      ]);
    } catch (error) {
      setCategorizationError(error instanceof Error ? error.message : "Categorization failed. Please try again.");
    } finally {
      setCategorizing(false);
    }
  };

  const activeProjects = useMemo(() => (projects.data ?? []).filter((project) => project.status === "active"), [projects.data]);
  const taskOptions = tasks.data ?? [];
  const reportData = report.data;
  const unallocatedEvents = unallocated.data?.events ?? [];

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 md:px-8">
      <PageHeader title="Productivity reports" description="See where your computer activity goes, what is matched to your work, and what Talorys still needs help identifying." />
      <section className="mb-6 flex flex-wrap items-end gap-3 rounded-xl border border-border bg-surface p-4">
        <label className="grid gap-1 text-xs text-fg-muted">From
          <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="grid gap-1 text-xs text-fg-muted">To
          <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </label>
        <div className="ml-auto">
          <Button variant="outline" size="sm" onClick={() => void Promise.all([report.refetch(), unallocated.refetch()])} loading={report.isFetching || unallocated.isFetching}>
            <RefreshCw className="h-4 w-4" /> Refresh
          </Button>
        </div>
      </section>

      {report.error ? <ErrorNotice error={report.error} onRetry={() => void report.refetch()} /> : report.isLoading || !reportData ? (
        <div className="flex justify-center py-16"><Spinner /></div>
      ) : (
        <>
          <section className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
            <Metric label="Active computer time" value={duration(reportData.total_active_seconds)} />
            <Metric label="Matched to projects" value={duration(reportData.matched_seconds)} />
            <Metric label="Unallocated activity" value={duration(reportData.unallocated_seconds)} />
            <Metric label="Tasks completed" value={String(reportData.tasks_completed)} />
            <Metric label="Overdue open tasks" value={String(reportData.overdue_open_tasks)} />
            <Metric label="Idle / AFK" value={duration(reportData.idle_seconds)} />
          </section>

          <div className="mb-6 grid items-start gap-6 lg:grid-cols-2">
            <section className="overflow-hidden rounded-xl border border-border bg-surface">
              <div className="border-b border-border px-4 py-3">
                <h2 className="text-sm font-semibold">Time by project</h2>
                <p className="mt-0.5 text-xs text-fg-muted">Based on ActivityWatch window records matched to projects.</p>
              </div>
              {!reportData.by_project.length ? <p className="p-6 text-center text-sm text-fg-muted">No project activity has been matched in this period yet.</p> : (
                <ul className="divide-y divide-border">
                  {reportData.by_project.map((project) => (
                    <li key={project.project_id ?? project.project_name} className="px-4 py-3">
                      <div className="flex items-center justify-between gap-3 text-sm">
                        <span className="min-w-0 truncate font-medium">{project.project_name}</span>
                        <span className="shrink-0 tabular-nums text-fg-muted">{duration(project.seconds)}</span>
                      </div>
                      <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-tertiary">
                        <div className="h-full rounded-full bg-accent" style={{ width: `${percent(project.seconds, reportData.total_active_seconds)}%` }} />
                      </div>
                      <p className="mt-1 text-xs text-fg-subtle">{project.tasks} task(s) identified</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="overflow-hidden rounded-xl border border-border bg-surface">
              <div className="border-b border-border px-4 py-3">
                <h2 className="text-sm font-semibold">Application usage</h2>
                <p className="mt-0.5 text-xs text-fg-muted">Observed foreground application time, excluding idle overlaps.</p>
              </div>
              {!reportData.by_application.length ? <p className="p-6 text-center text-sm text-fg-muted">No application activity available.</p> : (
                <ul className="divide-y divide-border">
                  {reportData.by_application.slice(0, 12).map((app) => (
                    <li key={app.application} className="px-4 py-3">
                      <div className="flex items-center justify-between gap-3 text-sm">
                        <span className="min-w-0 truncate">{app.application}</span>
                        <span className="shrink-0 tabular-nums text-fg-muted">{duration(app.seconds)}</span>
                      </div>
                      <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-tertiary">
                        <div className="h-full rounded-full bg-success" style={{ width: `${percent(app.seconds, reportData.total_active_seconds)}%` }} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <div className="mb-6 grid items-start gap-6 lg:grid-cols-2">
            <section className="overflow-hidden rounded-xl border border-border bg-surface">
              <div className="border-b border-border px-4 py-3">
                <h2 className="text-sm font-semibold">Time by milestone</h2>
                <p className="mt-0.5 text-xs text-fg-muted">Activity classified to tasks within each project milestone.</p>
              </div>
              {!reportData.by_milestone.length ? <p className="p-5 text-center text-sm text-fg-muted">No milestone time has been identified yet.</p> : (
                <ul className="divide-y divide-border">
                  {reportData.by_milestone.map((item) => (
                    <li key={item.milestone_id} className="px-4 py-3">
                      <div className="flex items-center justify-between gap-3 text-sm">
                        <span className="min-w-0 truncate font-medium">{item.milestone_name}</span>
                        <span className="shrink-0 tabular-nums text-fg-muted">{duration(item.seconds)}</span>
                      </div>
                      <p className="mt-1 text-xs text-fg-subtle">{item.project_name} · {item.tasks} task(s)</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="overflow-hidden rounded-xl border border-border bg-surface">
              <div className="border-b border-border px-4 py-3">
                <h2 className="text-sm font-semibold">Time by task</h2>
                <p className="mt-0.5 text-xs text-fg-muted">Actual active time from matched foreground activity.</p>
              </div>
              {!reportData.by_task.length ? <p className="p-5 text-center text-sm text-fg-muted">No task-level time has been identified yet.</p> : (
                <ul className="divide-y divide-border">
                  {reportData.by_task.slice(0, 12).map((item) => (
                    <li key={item.task_id} className="px-4 py-3">
                      <div className="flex items-center justify-between gap-3 text-sm">
                        <span className="min-w-0 truncate font-medium">{item.task_title}</span>
                        <span className="shrink-0 tabular-nums text-fg-muted">{duration(item.seconds)}</span>
                      </div>
                      <p className="mt-1 text-xs text-fg-subtle">{item.project_name}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <section className="mb-6 overflow-hidden rounded-xl border border-border bg-surface">
            <div className="border-b border-border px-4 py-3">
              <h2 className="text-sm font-semibold">Estimated versus observed task time</h2>
              <p className="mt-0.5 text-xs text-fg-muted">Observed time appears only where Talorys has a task-level match.</p>
            </div>
            {!reportData.estimate_accuracy.length ? <p className="p-6 text-center text-sm text-fg-muted">No tasks have both an estimate and matched activity yet.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-subtle text-xs text-fg-muted"><tr><th className="px-4 py-2">Task</th><th className="px-4 py-2">Estimate</th><th className="px-4 py-2">Observed</th><th className="px-4 py-2">Difference</th></tr></thead>
                  <tbody className="divide-y divide-border">
                    {reportData.estimate_accuracy.map((task) => (
                      <tr key={task.task_id}>
                        <td className="max-w-xs px-4 py-3">{task.task_title}</td>
                        <td className="px-4 py-3 tabular-nums">{duration(task.estimated_minutes * 60)}</td>
                        <td className="px-4 py-3 tabular-nums">{duration(task.actual_minutes * 60)}</td>
                        <td className="px-4 py-3 tabular-nums">{task.actual_minutes - task.estimated_minutes > 0 ? "+" : ""}{task.actual_minutes - task.estimated_minutes}m</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      <section className="overflow-hidden rounded-xl border border-border bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold">Unallocated activity</h2>
            <p className="mt-0.5 text-xs text-fg-muted">{unallocated.data?.pending ?? 0} waiting for categorization · review records without confident matches.</p>
          </div>
          <Button size="sm" variant="outline" onClick={() => void categorize()} disabled={categorizing || (unallocated.data?.pending ?? 0) === 0} loading={categorizing}>
            <Activity className="h-4 w-4" /> {categorizing ? "Categorizing…" : "Categorize now"}
          </Button>
        </div>
        {categorizationMessage ? <p role="status" className="border-b border-border px-4 py-3 text-sm text-fg-muted">{categorizationMessage}</p> : null}
        {categorizationError ? <div role="alert" className="border-b border-border px-4 py-3 text-sm text-danger">{categorizationError}</div> : null}
        {unallocated.error ? <div className="p-4"><ErrorNotice error={unallocated.error} onRetry={() => void unallocated.refetch()} /></div> : unallocated.isLoading ? (
          <div className="flex justify-center p-8"><Spinner /></div>
        ) : !unallocatedEvents.length ? (
          <EmptyState icon={<Unplug className="h-7 w-7" />} title="Nothing unallocated">Talorys has no unmatched activity records to review.</EmptyState>
        ) : (
          <ul className="divide-y divide-border">
            {unallocatedEvents.slice(0, 40).map((event) => {
              const selected = assignments[event.id] ?? { project_id: "", task_id: "" };
              return (
                <li key={event.id} className="space-y-3 px-4 py-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm font-medium">{event.window_title || event.application || event.browser_url || "Computer activity"}</p>
                      <p className="mt-1 break-all text-xs text-fg-muted">{event.application ?? event.bucket_client} · {new Date(event.occurred_at).toLocaleString()} · {duration(event.duration_seconds)}</p>
                    </div>
                    <Badge>{event.classification_status}</Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Select value={selected.project_id} onChange={(e) => setAssignments((old) => ({ ...old, [event.id]: { project_id: e.target.value, task_id: "" } }))}>
                      <option value="">Choose project</option>
                      {activeProjects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                    </Select>
                    <Select value={selected.task_id} onChange={(e) => setAssignments((old) => ({ ...old, [event.id]: { project_id: "", task_id: e.target.value } }))}>
                      <option value="">Choose task</option>
                      {taskOptions.filter((task) => task.status !== "done").map((task) => <option key={task.id} value={task.id}>{task.title}</option>)}
                    </Select>
                    <Button size="sm" disabled={!selected.project_id && !selected.task_id} onClick={() => void assign(event)}>Assign</Button>
                    <Button size="sm" variant="ghost" onClick={() => void ignore(event)}>Ignore</Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="rounded-xl border border-border bg-surface px-4 py-3"><p className="text-2xl font-semibold tabular-nums">{value}</p><p className="mt-1 text-xs text-fg-muted">{label}</p></div>;
}
