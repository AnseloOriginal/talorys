# Productivity Engine

## Product decisions

Talorys is a personal productivity system built from reusable, user-defined entities. There is no course-, school-, or project-type-specific business logic.

### Work hierarchy

- Project: optional top-level container for any kind of undertaking.
- Milestone: optional outcome within a project.
- Task: actionable work item; may be standalone, directly under a project, or associated with a milestone.
- Subtask: child task. Subtasks may be nested; project and milestone context inherit from the parent unless explicitly changed through a valid update.
- A task has at most one parent and one milestone. A milestone belongs to exactly one project.
- Milestone progress is derived from its descendant leaf tasks; no manually maintained percentage.
- Existing projects, tasks, notes, project links and approval-based AI task plans must remain compatible.
- Task timing includes estimated duration and planned scheduling, kept separate from deadline/due date.

AI may propose a complete project + milestones + tasks + subtasks, or add milestones/tasks to an existing project. It must use the existing review-and-confirm pattern: no records are created until the owner confirms the proposed hierarchy.

## Week board

The owner places projects on weekdays (core, extras, or every open day). Today
and the daily planner use that day's projects. An empty board leaves planning
unchanged. See the [app guide](app-guide.md#week-board).

## AI provider infrastructure

Keep the existing `AIProvider` contract, but introduce a provider registry/factory and a settings-driven router.

Initial providers:
- Cloudflare Workers AI (existing)
- Groq
- Google Gemini
- Anthropic Claude

Provider credentials are entered through Settings → AI, encrypted at rest using a dedicated Worker secret, never returned to the client and never included in backup exports. The owner may independently select provider and model for chat, project/task planning, daily planning, scheduled routines, memory checks and event classification.

Each capability has its own provider/model, retry policy and ordered fallback list. Retries use bounded exponential backoff with jitter and a maximum elapsed-time/request cap. Retry only transient failures (429, 5xx, network/timeouts); do not retry invalid credentials, invalid requests or unsupported models; move straight to the next fallback. Provider switching must be visible in activity/usage logs and respect the owner's explicit consent to send relevant context to connected providers.

Usage accounting records provider, model, capability, retries, failures and usage receipts. Preserve existing Cloudflare-specific neuron estimates without pretending external provider usage is Cloudflare usage.

## Automatic activity intelligence

For end-user setup, install and start ActivityWatch separately, then enable **Settings → Privacy → ActivityWatch computer activity** in Talorys Desktop. ActivityWatch must be running locally at `http://127.0.0.1:5600`. See [the ActivityWatch setup guide](activitywatch.md).

Desktop app connects to ActivityWatch on loopback through the Tauri/Rust backend; the browser must not access the local service directly. ActivityWatch is a local source, not a public endpoint. Collection and upload are opt-in, disabled by default, and must stop when consent is withdrawn. The owner can choose 7/30/90-day activity-history retention or delete all collected activity.

Collector obtains application/window/browser/idle events where available, normalizes and deduplicates time intervals, tracks source bucket/cursor/watermark, handles gaps and clock changes, and batches uploads. It must avoid counting overlapping watchers twice. Keep raw events only under configurable retention; derived aggregates remain available longer. The user explicitly permits upload to AI providers, but UI must still show collection categories, provider routing, retention and deletion controls.

Activity classification:
- Run when new activity arrives using a short debounce/coalescing window, not one inference call per raw event.
- Run a reconciliation pass hourly to re-evaluate unmatched or low-confidence records against current projects, milestones, tasks, subtasks and recent context.
- Store matched records with confidence, rationale, provider/model and categorizer version.
- Store unmatched activity in a first-class Unallocated Activity view, grouped into useful sessions/application summaries.
- Never fabricate matches. Low-confidence and unmatched data stays visible for the user to inspect/reassign.
- Deduplicate jobs by event range/watermark and enforce provider budgets.
- Local collection continues when cloud is unreachable; upload and categorization resume later.
- Manual task timers may exist as an optional correction/verification tool, but automatic activity inference is the primary workflow.

## Adaptive planning

Add configurable working availability by weekday, working-hour windows, breaks, and non-working days. One-off overrides are date-scoped and can be set conversationally (e.g. extra available time today, unavailable this evening); they never rewrite the recurring schedule.

The planning engine is deterministic for constraints and scheduling, with AI used for reasoning, contextual ranking and explanations:
- Enforce working windows, breaks, capacity, deadlines, priorities, dependencies and existing planned blocks.
- Respect task estimated durations and learned duration distributions.
- Generate both a prioritized task list and optional time blocks for today/tomorrow.
- Persist plan snapshots, recommendations, accepted/deferred feedback and overrides. Accepted/deferred feedback should influence later ranking, while a task deferred for a date stays out of that date’s replans.
- Replan after task completion, new urgent tasks, schedule overrides or major activity changes, with user-visible changes.
- Unfinished tasks are reconsidered, not blindly copied.
- No calendar integration is required for V1.

## Protected automations

System automations appear in the existing Automations screen, clearly identified as system-managed and non-removable. They can expose supported settings (enabled/disabled where safe, cadence, provider/model, retry limits), but users cannot delete them:
- Activity categorization on new data (debounced).
- Hourly activity reconciliation.
- Daily plan generation/refresh (time configurable).
- Weekly report generation (optional).

Use stable internal IDs and enforce protection in API/service layers, not only in the UI. Existing user-created automations remain editable/deletable as before.

## Reports

Report from canonical task/project/session/activity records:
- Time by project/milestone/task and unallocated time.
- Application usage by time window.
- Actual versus estimated task duration and confidence/sample size.
- Completion throughput, overdue work and milestone progress.
- Daily/weekly trends and generated summaries.
Clearly distinguish observed activity, inferred categorization and manually corrected assignments. Avoid a single simplistic productivity score. The optional weekly summary should include completion throughput, observed activity, project allocation and overdue work, with a configurable schedule.

## Suggested implementation sequence

1. Work hierarchy and migration: milestones, task parent relationships/subtasks, estimates, APIs, UI, AI plan drafts, backup and offline sync.
2. Provider registry, encrypted credentials, per-capability routing, retries/fallbacks and tests.
3. Tauri ActivityWatch collector, sync ingestion, raw/aggregate storage, classification queue, unallocated view and protected automations.
4. Availability settings, one-off conversational overrides, deterministic planning constraints and daily-plan UI.
5. Reports and feedback loop for duration estimates/categorization quality.

Each stage is tested and deployable independently. Existing task, project, offline, approval, automation and backup behavior must remain backward compatible.
