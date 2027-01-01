import { type FormEvent, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import type { Note, Project, Task } from "@talorys/shared";
import { ArrowLeft, ArrowUpRight, Circle, CircleDot, FolderKanban, MessageSquare, Plus } from "lucide-react";
import { Badge, Button, EmptyState, ErrorNotice, Input, PageHeader, Select, Spinner } from "../components/ui";
import { keys, useApiMutation, useProject, useProjects, useProjectTasks, useProjectMilestones, useNotes, useTimezone } from "../hooks/queries";
import { api, ApiError } from "../lib/api";
import { formatDue } from "../lib/utils";
import { useI18n } from "../lib/i18n";
import { NoteEditor } from "./NotesPage";

const STATUS_KEYS = {
  active: "projects.statusActive",
  paused: "projects.statusPaused",
  completed: "projects.statusCompleted",
  archived: "projects.statusArchived",
} as const;

export default function ProjectsPage() {
  const { projectId } = useParams();
  if (projectId) return <ProjectDetail key={projectId} id={projectId} />;
  return <ProjectList />;
}

function ProjectList() {
  const { data: projects = [], isLoading, error, refetch } = useProjects();
  const { t } = useI18n();
  const [name, setName] = useState("");
  const create = useApiMutation((title: string) => api("/projects", { method: "POST", body: { name: title } }), {
    invalidate: [keys.projects, keys.today],
    success: t("projects.created"),
    onSuccess: () => setName(""),
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) create.mutate(name.trim());
  }
  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-8 md:px-8">
      <PageHeader title={t("projects.title")} description={t("projects.description")} />
      <form onSubmit={submit} className="mb-6 flex gap-2">
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder={t("projects.newName")} aria-label={t("projects.newName")} />
        <Button type="submit" disabled={!name.trim()} loading={create.isPending}><Plus className="h-4 w-4" />{t("projects.add")}</Button>
      </form>
      {error ? <ErrorNotice error={error} onRetry={() => void refetch()} /> : isLoading ? <div className="flex justify-center py-16"><Spinner /></div> : !projects.length ? (
        <EmptyState icon={<FolderKanban className="h-9 w-9" />} title={t("projects.emptyTitle")}>{t("projects.emptyBody")}</EmptyState>
      ) : (
        <ul className="grid gap-3">
          {projects.map((project) => (
            <li key={project.id}>
              <Link to={`/projects/${project.id}`} className="block h-full rounded-xl border border-border bg-surface p-4 transition-colors hover:border-border-strong hover:bg-subtle">
                <div className="flex items-start justify-between gap-3">
                  <h2 className="font-medium [overflow-wrap:anywhere]">{project.name}</h2>
                  <Badge tone={project.status === "active" ? "accent" : "neutral"}>{t(STATUS_KEYS[project.status])}</Badge>
                </div>
                <p className="mt-2 line-clamp-2 text-sm text-fg-muted">{project.description || t("projects.noDescription")}</p>
                <span className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-accent">{t("projects.open")}<ArrowUpRight className="h-3.5 w-3.5" /></span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ProjectDetail({ id }: { id: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const tz = useTimezone();
  const detail = useProject(id);
  const tasks = useProjectTasks(id);
  const milestones = useProjectMilestones(id);
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "notes" ? "notes" : "plan";
  const [milestoneName, setMilestoneName] = useState("");
  const createMilestone = useApiMutation(
    (name: string) => api(`/projects/${id}/milestones`, { method: "POST", body: { name } }),
    {
      invalidate: [keys.projectMilestones(id), [...keys.projectDetails, id], keys.today],
      success: "Milestone created",
      onSuccess: () => setMilestoneName(""),
    },
  );
  const update = useApiMutation((status: Project["status"]) => api(`/projects/${id}`, { method: "PATCH", body: { status } }), {
    invalidate: [keys.projects, [...keys.projectDetails, id], keys.today],
    success: t("projects.saved"),
  });
  if (detail.isLoading || tasks.isLoading) return <div className="flex justify-center py-24"><Spinner /></div>;
  if (detail.error instanceof ApiError && detail.error.status === 404) return <EmptyState title={t("projects.notFound")} action={<Link to="/projects" className="text-accent hover:underline">{t("projects.viewAll")}</Link>} />;
  if (detail.error) return <div className="mx-auto max-w-3xl p-8"><ErrorNotice error={detail.error} onRetry={() => void detail.refetch()} /></div>;
  if (tasks.error) return <div className="mx-auto max-w-3xl p-8"><ErrorNotice error={tasks.error} onRetry={() => void tasks.refetch()} /></div>;
  if (!detail.data) return null;

  const { project, task_counts } = detail.data;
  const open = tasks.data ?? [];
  const byId = new Map(open.map((task) => [task.id, task]));
  // A subtask without its own milestone sits with its parent.
  const milestoneOf = (task: Task): string | null => {
    for (let current: Task | undefined = task, depth = 0; current && depth < 20; depth++) {
      if (current.milestone_id) return current.milestone_id;
      current = current.parent_task_id ? byId.get(current.parent_task_id) : undefined;
    }
    return null;
  };
  const known = new Set(milestones.data?.map((m) => m.id));
  const loose = open.filter((task) => !known.has(milestoneOf(task) ?? ""));
  const planningPrompt = t("projects.planPrompt", { project: project.name });
  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-8 md:px-8">
      <Link to="/projects" className="mb-5 inline-flex items-center gap-1.5 text-sm font-medium text-fg-muted hover:text-fg"><ArrowLeft className="h-4 w-4" />{t("projects.viewAll")}</Link>
      <PageHeader
        title={project.name}
        description={project.description || t("projects.noDescription")}
        actions={
          <Select value={project.status} onChange={(e) => update.mutate(e.target.value as Project["status"])} disabled={update.isPending} aria-label={t("projects.status")} className="w-auto">
            {(Object.keys(STATUS_KEYS) as Project["status"][]).map((status) => <option key={status} value={status}>{t(STATUS_KEYS[status])}</option>)}
          </Select>
        }
      />
      <div role="tablist" className="mb-6 flex border-b border-border">
        {(["plan", "notes"] as const).map((name) => (
          <button key={name} type="button" role="tab" aria-selected={tab === name} onClick={() => setParams(name === "notes" ? { tab: name } : {}, { replace: true })}
            className={`-mb-px h-11 flex-1 border-b-2 text-sm font-medium sm:flex-none sm:px-6 ${tab === name ? "border-accent text-accent" : "border-transparent text-fg-muted"}`}>
            {name === "plan" ? "Plan" : "Notes"}
          </button>
        ))}
      </div>
      {tab === "notes" ? <ProjectNotes projectId={id} /> : <>
      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-border bg-surface p-4"><p className="text-2xl font-semibold tabular-nums">{task_counts.open}</p><p className="mt-1 text-xs text-fg-muted">{t("projects.openTasks")}</p></div>
        <div className="rounded-xl border border-border bg-surface p-4"><p className="text-2xl font-semibold tabular-nums">{task_counts.completed}</p><p className="mt-1 text-xs text-fg-muted">{t("projects.completedTasks")}</p></div>
        <div className="col-span-2 flex items-center gap-2 rounded-xl border border-border bg-surface p-3 sm:col-span-1">
          <Link to={`/chat?prompt=${encodeURIComponent(planningPrompt)}`} className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-lg bg-accent px-3 text-sm font-medium text-accent-fg hover:opacity-90"><MessageSquare className="h-4 w-4" />{t("projects.plan")}</Link>
        </div>
      </div>
      <section className="mb-8">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">Milestones</h2>
            <p className="mt-0.5 text-xs text-fg-muted">Break this project into outcomes and track their task progress.</p>
          </div>
        </div>
        <form
          className="mb-3 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (milestoneName.trim()) createMilestone.mutate(milestoneName.trim());
          }}
        >
          <Input value={milestoneName} onChange={(event) => setMilestoneName(event.target.value)} maxLength={200} placeholder="New milestone name" aria-label="New milestone name" />
          <Button type="submit" disabled={!milestoneName.trim()} loading={createMilestone.isPending}><Plus className="h-4 w-4" />Add milestone</Button>
        </form>
        {milestones.error ? <ErrorNotice error={milestones.error} onRetry={() => void milestones.refetch()} /> : milestones.isLoading ? (
          <div className="flex justify-center py-6"><Spinner /></div>
        ) : !milestones.data?.length ? (
          <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-fg-muted">No milestones yet. Add one to organize this project's work.</p>
        ) : (
          <ul className="grid gap-3">
            {milestones.data.map((milestone) => (
              <li key={milestone.id} className="rounded-xl border border-border bg-surface p-4">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="min-w-0 font-medium [overflow-wrap:anywhere]">{milestone.name}</h3>
                  <Badge tone={milestone.status === "completed" ? "success" : milestone.status === "in_progress" ? "accent" : "neutral"}>{milestone.status.replace("_", " ")}</Badge>
                </div>
                {milestone.description && <p className="mt-1 text-xs text-fg-muted">{milestone.description}</p>}
                <div className="mt-4 flex items-center justify-between text-xs text-fg-muted">
                  <span>{milestone.task_counts.completed} / {milestone.task_counts.total} leaf tasks complete</span>
                  <span className="tabular-nums">{milestone.progress}%</span>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-tertiary">
                  <div className="h-full rounded-full bg-accent" style={{ width: `${milestone.progress}%` }} />
                </div>
                {milestone.due_at && <p className="mt-2 text-xs text-fg-subtle">Due {formatDue(milestone.due_at, tz, i18n.locale)}</p>}
                <TaskRows projectId={id} tasks={open.filter((task) => milestoneOf(task) === milestone.id)} />
                <AddTask projectId={id} milestoneId={milestone.id} group={milestone.name} />
                <Link to={`/chat?prompt=${encodeURIComponent(`Help me plan the tasks for milestone "${milestone.name}" in project "${project.name}".`)}`} className="mt-3 inline-flex text-xs font-medium text-accent hover:underline">Plan milestone tasks <ArrowUpRight className="ml-1 h-3.5 w-3.5" /></Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="rounded-xl border border-border bg-surface p-4">
        <h2 className="text-sm font-semibold">Tasks without a milestone</h2>
        <TaskRows projectId={id} tasks={loose} milestones={milestones.data} />
        <AddTask projectId={id} group="this project" />
      </section>
      <Link to={`/tasks?project=${id}&view=open`} className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-accent hover:underline">{t("projects.allTasks")}<ArrowUpRight className="h-4 w-4" /></Link>
      </>}
    </div>
  );
}

const taskInvalidates = (projectId: string) => [keys.tasks, keys.today, keys.projectDetails, keys.projectMilestones(projectId)];

function TaskRows({ projectId, tasks, milestones }: { projectId: string; tasks: Task[]; milestones?: { id: string; name: string }[] }) {
  const i18n = useI18n();
  const tz = useTimezone();
  const change = useApiMutation((v: { id: string; body: Partial<Task> }) => api(`/tasks/${v.id}`, { method: "PATCH", body: v.body }), { invalidate: taskInvalidates(projectId) });
  if (!tasks.length) return null;
  return (
    <ul className="mt-2 divide-y divide-border">
      {tasks.map((task) => (
        <li key={task.id} className="flex items-center gap-2">
          <button type="button" aria-label={`Complete ${task.title}`} disabled={change.isPending} onClick={() => change.mutate({ id: task.id, body: { status: "done" } })} className="flex h-11 w-8 shrink-0 items-center">
            {task.status === "in_progress" ? <CircleDot className="h-5 w-5 text-accent" /> : <Circle className="h-5 w-5 text-fg-subtle" />}
          </button>
          <Link to={`/tasks?project=${projectId}&task=${task.id}`} className="min-w-0 flex-1 py-2 text-[15px] [overflow-wrap:anywhere]">
            {task.title}
            {task.due_at && <span className="block text-xs text-fg-subtle">{formatDue(task.due_at, tz, i18n.locale)}</span>}
          </Link>
          {!!milestones?.length && (
            <Select value="" onChange={(e) => change.mutate({ id: task.id, body: { milestone_id: e.target.value } })} aria-label={`Move ${task.title} to a milestone`} className="h-8 w-24 shrink-0 text-xs">
              <option value="" disabled>Move to</option>
              {milestones.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
          )}
        </li>
      ))}
    </ul>
  );
}

function AddTask({ projectId, milestoneId, group }: { projectId: string; milestoneId?: string; group: string }) {
  const [title, setTitle] = useState("");
  const create = useApiMutation((value: string) => api("/tasks", { method: "POST", body: { title: value, project_id: projectId, milestone_id: milestoneId ?? null } }), {
    invalidate: taskInvalidates(projectId),
    onSuccess: () => setTitle(""),
  });
  return (
    <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (title.trim() && !create.isPending) create.mutate(title.trim()); }}>
      <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} placeholder="Add a task" aria-label={`Task for ${group}`} />
      <Button type="submit" variant="secondary" disabled={!title.trim()} loading={create.isPending} aria-label={`Add to ${group}`}><Plus className="h-4 w-4" /></Button>
    </form>
  );
}

function ProjectNotes({ projectId }: { projectId: string }) {
  const [params, setParams] = useSearchParams();
  const noteId = params.get("note");
  const notes = useNotes();
  const create = useApiMutation(() => api<{ note: Note }>("/notes", { method: "POST", body: { title: "Untitled", content: "", project_id: projectId } }), {
    invalidate: [["notes"]],
    onSuccess: (r) => setParams({ tab: "notes", note: r.note.id, edit: "1" }),
  });
  const back = () => setParams({ tab: "notes" });
  if (noteId) return (
    <>
      <button type="button" onClick={back} className="mb-3 hidden items-center gap-1.5 text-sm font-medium text-fg-muted md:inline-flex"><ArrowLeft className="h-4 w-4" />All project notes</button>
      <div className="h-[70dvh] overflow-hidden rounded-xl border border-border bg-surface"><NoteEditor key={noteId} id={noteId} onBack={back} /></div>
    </>
  );
  if (notes.error) return <ErrorNotice error={notes.error} onRetry={() => void notes.refetch()} />;
  if (notes.isLoading) return <div className="flex justify-center py-12"><Spinner /></div>;
  const mine = (notes.data ?? []).filter((note) => note.project_id === projectId);
  return (
    <>
      <Button onClick={() => create.mutate(undefined)} loading={create.isPending} className="mb-3"><Plus className="h-4 w-4" />New note</Button>
      {!mine.length ? <p className="text-sm text-fg-muted">No notes for this project yet.</p> : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
          {mine.map((note) => (
            <li key={note.id}>
              <button type="button" onClick={() => setParams({ tab: "notes", note: note.id })} className="block w-full px-4 py-3 text-left hover:bg-subtle">
                <span className="block text-[15px] font-medium">{note.title || "Untitled"}</span>
                <span className="block truncate text-xs text-fg-muted">{note.content.slice(0, 120)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
