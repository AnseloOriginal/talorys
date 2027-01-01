# Talorys

**Your personal AI agent. Your own cloud.**

Talorys is a free, open-source personal AI assistant that runs entirely inside
**your own Cloudflare account**. It chats with you, remembers what matters,
plans your day and week around your projects, tracks money and goals, and runs
reminders on a schedule, without any server, database or account operated by
the Talorys developers.

This repository is [AnseloOriginal's](https://github.com/AnseloOriginal/talorys)
fork of [rociiu/talorys](https://github.com/rociiu/talorys). It adds the week
board, Finance, IELTS Coach, Bucket List, more AI providers and other changes.

> **Note:** `npx create-talorys@latest` and Appflare install the
> **upstream** release, not this fork. To run this fork, follow [Deploy](#4-deploy).

---

## 1. What Talorys is

The app has six areas. Pages within an area appear as tabs; on a phone, Life and
Insights sit under **More**. See the [app guide](docs/app-guide.md).

| Area | Pages |
| --- | --- |
| **Today** | The day's core and extra projects from your week board (or overdue and upcoming tasks if you have no board), recommendations and reminders |
| **Chat** | Streaming assistant with tool activity, approvals and Copy transcript |
| **Plan** | Projects, Tasks, Week board, Daily planner, Automations |
| **Library** | Notes, Memory |
| **Life** | Finance, IELTS Coach, Bucket List |
| **Insights** | Reports, Events |

- **A private assistant** — chat with streaming responses, Markdown and tool activity indicators. It can manage tasks, projects and milestones (deleting a milestone needs your approval), and **Copy transcript** copies a conversation, including tool calls, for debugging.
- **AI providers** — Cloudflare Workers AI by default, or your own Groq, Google Gemini or Anthropic Claude key. Provider, model, retries and up to two fallbacks are set per capability in Settings → AI.
- **Projects and week board** — project pages have Plan (milestones and their tasks) and Notes tabs. Drag projects onto weekdays as the core project, an extra or an every-day project, and Today follows that plan.
- **Daily planner** — time blocks for today or tomorrow that fit your working hours, with "Useful" and "Not today" feedback. Falls back to priority rules without AI.
- **Finance** — accounts, transactions, a give-every-unit-a-job monthly plan, savings goals, budgets and a cash-flow forecast. New entries made offline are queued.
- **Bucket List** — things to buy, do, sell, learn, visit or build, each of which can be turned into a task.
- **Desktop app** — a Tauri build that stays in the system tray, can start at login and collects ActivityWatch data if you opt in.
- **Memory** — durable personal facts and preferences you can view, edit and delete. Only the most relevant memories are sent to the model on each turn.
- **Semantic recall (optional)** — finds memories by meaning as well as keyword, lists them newest first with their saved date, and lets the agent find tasks, notes and automations by meaning. Off by default; turn it on with the **Semantic memory recall** switch near the bottom of Settings → AI (its other settings appear once it is on), or install with `--semantic`. See [docs/semantic-recall.md](docs/semantic-recall.md).
- **Memory history** — facts that change over time: when you say you sold your car, Talorys asks you whether the old one is now a past fact, and with the optional AI check a confident answer does it for you. Unclear conflicts also wait for your review. See [docs/memory-history.md](docs/memory-history.md).
- **Reports** — nested subtasks, activity-based time reports and optional weekly summaries. The Talorys desktop app can collect local computer activity through [ActivityWatch](docs/activitywatch.md); collection and upload are opt-in. See [docs/productivity-engine.md](docs/productivity-engine.md).
- **IELTS Coach** — generate original Academic Reading, Listening, Writing and Speaking practice with deterministic objective marking and rubric-guided AI feedback. Practice is stored in your private Talorys database; AI feedback is explicitly an estimate, not an official IELTS score. See [docs/ielts-coach.md](docs/ielts-coach.md).
- **Tasks, notes and projects** — full CRUD in the UI, and from chat ("Add a task to review my project tomorrow"). Chat task due dates reject impossible calendar dates, including timestamps with explicit UTC offsets.
- **Offline work and local sync** — tasks, notes and projects are stored in the browser's IndexedDB and can be edited offline; changes are queued for sync when you're online. Cached read-only data is available offline, and pending edits can be sent with **Sync now**.
- **AI task planning** — describe a goal ("Plan the tasks to launch my iOS app next month") and Talorys proposes a plan as an interactive card in chat. Review, edit or remove tasks, pick a project, then confirm: nothing is created until you do, and confirming creates everything at once, exactly once.
- **Automations** — one-time and recurring reminders, daily task digests and optional AI routines, delivered to an in-app notification center. They run on Durable Object alarms, so nothing has to stay online.
- **Event ingestion (webhooks)** — receive authenticated webhooks from GitHub, Home Assistant, iOS Shortcuts, or custom apps inside your own Cloudflare account. Deterministic Trigger → Conditions → Actions rules create tasks, notes, notifications, activity entries, or reviewable memory proposals without requiring AI; optional AI classification is off by default and strictly budgeted. See [docs/event-ingestion.md](docs/event-ingestion.md).
- **Push notifications** — reminders, digests and routines also arrive as system notifications on the phones and computers you turn them on for, even when Talorys is closed (Settings → General). Uses standard Web Push, encrypted end to end; on iPhone and iPad, add Talorys to the Home Screen first.
- **Chat alerts** — a system notification when a reply finishes or needs your approval while you're in another window (Settings → General, per device). Talorys must stay open, since closing it stops the reply.
- **Remote MCP servers (optional)** — connect remote [MCP](https://modelcontextprotocol.io) servers in Settings → Integrations (no auth, a bearer token, or OAuth sign-in) and choose which of their tools Talorys may use. Tools start off, and calls that may change something wait for your approval. Not used by scheduled routines. See [docs/mcp.md](docs/mcp.md).
- **Web search (optional)** — let Talorys look things up on the web in chat with [Tavily](https://tavily.com) or [Exa](https://exa.ai) using your own API key (both have free monthly allowances), or [You.com](https://you.com), which works without a key. Off by default; by default each query waits for your approval. Only the query is sent, and Talorys never opens pages. See [docs/web-search.md](docs/web-search.md).
- **Single-user by design** — no signup, no accounts, no teams. The installer sets the owner password.
- **Works without AI** — Today, tasks, notes, memories and reminders keep working if Workers AI is unavailable or your free quota is used up.

### Screenshots

Captured from a local stack with sample data and the mock AI provider.

| Today | Chat with tool activity |
| --- | --- |
| ![Today](docs/screenshots/today.png) | ![Chat](docs/screenshots/chat.png) |
| **Project plan** | **Tasks** |
| ![Project](docs/screenshots/projects.png) | ![Tasks](docs/screenshots/tasks.png) |
| **Week board** | **Daily planner** |
| ![Week board](docs/screenshots/week.png) | ![Daily planner](docs/screenshots/planner.png) |
| **Notes** | **Memory (dark mode)** |
| ![Notes](docs/screenshots/notes.png) | ![Memory](docs/screenshots/memory.png) |
| **Finance** | **Bucket List** |
| ![Finance](docs/screenshots/finance.png) | ![Bucket List](docs/screenshots/bucket-list.png) |
| **IELTS Coach** | **Automations** |
| ![IELTS Coach](docs/screenshots/ielts.png) | ![Automations](docs/screenshots/automations.png) |
| **Settings** | **Sign in** |
| ![Settings](docs/screenshots/settings.png) | ![Login](docs/screenshots/login.png) |

<p align="center"><img src="docs/screenshots/mobile.png" alt="Today on a phone" width="260"> &nbsp; <img src="docs/screenshots/mobile-more.png" alt="More menu on a phone" width="260"></p>

## 2. How it works

```
Browser ──HTTPS──▶ Cloudflare Worker (workers.dev)
                         ├─ Static assets: React frontend
                         └─ /api/*: Hono API
                                  │ getAgentByName("personal-agent")
                                  ▼
                         TalorysAgent — Cloudflare Agents SDK Durable Object
                           ├─ SQLite: conversations, memories, tasks, notes, projects,
                           │          automations, sessions, settings, usage
                           ├─ Workers AI (default) or Groq / Gemini / Claude
                           └─ Alarms: reminders and recurring schedules
```

- The same Worker serves the frontend and API from one `workers.dev` origin.
- Static assets are served by the Worker assets binding; `/api/*` is routed
  through the Worker first.
- Authentication and authorization happen in the Worker, not the frontend.
- Chat responses stream as Server-Sent Events end-to-end.

More detail: [docs/architecture.md](docs/architecture.md).

## 3. Cloudflare services used

| Service | Used for | Free plan |
| --- | --- | --- |
| Cloudflare Workers | Frontend + API | Yes |
| Durable Objects (SQLite) | All data, scheduling alarms | Yes |
| Workers AI | Default chat model (`@cf/zai-org/glm-4.7-flash`) | Yes, daily allocation |

Groq, Gemini and Claude are optional and billed by those providers.

Talorys does **not** provision Cloudflare Pages, R2, D1, KV, Vectorize, AI
Search, Workflows or any paid service for the standard single-Worker install.

## 4. Deploy

This fork deploys as a single Worker through the
[Deploy workflow](.github/workflows/deploy-cloudflare.yml), which runs on every
push to `main` (or manually).

1. Fork the repository.
2. Under GitHub **Settings → Secrets and variables → Actions**, add
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
3. Add `TALORYS_OWNER_PASSWORD` (a strong password) and
   `TALORYS_SESSION_SECRET` (a random 256-bit value).
4. Optional: `TALORYS_AI_PROVIDER_CREDENTIAL_KEY` (needed to save Groq, Gemini
   or Claude keys), `TALORYS_MCP_CREDENTIAL_KEY`, `TALORYS_EVENT_CREDENTIAL_KEY`,
   `TALORYS_VAPID_PUBLIC_KEY` and `TALORYS_VAPID_PRIVATE_KEY`.
5. Run the workflow. Never change a `*_CREDENTIAL_KEY` once set.

The API token needs Workers Scripts: Edit, Workers AI: Read and Account
Settings: Read. Details, and the upstream installer, are in
[docs/deployment.md](docs/deployment.md).

## 5. Access

Open the URL the installer prints and enter your owner password. Today shows what needs attention; use Chat whenever you want help or want to describe a plan.
Sign in from any number of devices — they are all the same owner. Manage
sessions under **Settings → Security**.

Forgot the password? Change the `TALORYS_OWNER_PASSWORD` secret and run the
Deploy workflow again. (Installer-based installs use
`npx create-talorys@latest reset-password`.)

## 6. Where your data lives

All data is stored in a single SQLite-backed Durable Object (`personal-agent`)
**in your Cloudflare account**. Talorys has no telemetry, analytics, tracking or
advertising code and sends nothing to its developers.

Cloudflare processes your data to provide its services — including running
Workers AI inference on your chat messages and the relevant memories included
in each prompt. Review Cloudflare's privacy policy and Workers AI terms.

If you choose Groq, Gemini or Claude, prompts and relevant context go to that
provider.

If you connect a remote MCP server, calling one of its tools sends that call's
arguments to the server, outside your Cloudflare account. Nothing is sent to an
MCP server unless you connected it and turned the tool on. See
[docs/mcp.md](docs/mcp.md#privacy).

Security model and threat mitigations: [docs/security.md](docs/security.md).

Calling the API from scripts with personal access tokens: [docs/remote-access.md](docs/remote-access.md).

## 7. What is free and what may cost money

Talorys is designed to fit the **Cloudflare Workers Free plan** and never enables
paid features on its own. It is not "unlimited free", though:

- Free plans have account-level quotas (requests, Durable Object usage, a daily
  Workers AI Neuron allocation). Quotas are set by Cloudflare and can change.
- When the AI allocation is exhausted, chat shows a clear message and resumes
  after the daily reset. Everything else keeps working, and your data is untouched.
- If your account is on a paid plan, usage beyond included amounts is billed by
  Cloudflare under your plan.

If you select Groq, Gemini or Claude, the context for that capability is sent to
that provider and billed under your account there.

Built-in guardrails (adjustable in **Settings → AI**): max output tokens, max
context tokens (older history is summarized), max tool calls and reasoning
steps per request, max AI requests per day (every chat-model call counts, including
each reasoning step, history summary and memory check), and max scheduled AI runs
per day. Embeddings have their own daily request cap. Simple reminders and task
digests never use AI.

The Usage panel separates **provider-reported tokens** from **fallback token
estimates**, and shows local estimated Neurons and USD inference value for today
and the last seven days. Model-specific estimates use static published Workers AI
rates at the time each call is recorded; the pricing date and source are linked
in the panel. They are **not a Cloudflare bill or quota balance**: account-wide
usage and free allowances are excluded. No account credentials or extra network
calls are needed for these estimates.

Unsupported models remain unpriced, not free. Mixed coverage is labelled as a
partial subtotal, while historical mixed token counts retain an unknown model
and provenance and cannot be repriced. Demo/mock calls show estimated tokens but
have no real AI consumption and no Neuron or USD estimate. Completed model steps
remain counted if a later step fails or is cancelled; steps without a usage
receipt cannot be measured. Use the linked Cloudflare dashboard for account-level
usage and billing.

## 8. Local development

Requirements: Node.js 22.12+.

```bash
git clone https://github.com/AnseloOriginal/talorys.git
cd talorys
npm install
npm run dev
```

`npm run dev` starts the agent Worker (`wrangler dev`, port 8787), the local Pages
Function proxy with its service binding (`wrangler pages dev`, port 8788) and
the Vite UI (http://localhost:5173) in one terminal. The Pages proxy is for
local development and legacy deployments; production uses the single Worker.
It creates
`apps/agent/.dev.vars` with a local password (`talorys-dev-password`, override
with `TALORYS_DEV_PASSWORD`) and uses the deterministic mock AI provider, so no
Cloudflare login is needed. State persists in `.wrangler/state`.

Other scripts: `npm run build`, `npm test`, `npm run test:e2e`, `npm run test:pack`,
`npm run typecheck`, `npm run lint`. See [docs/development.md](docs/development.md).

## 9. Back up your data

- **Settings → Privacy → Download backup** produces `talorys-backup.json` with
  conversations, memories, tasks, notes, projects, settings, automations and
  event configuration/history (never sessions, credentials, webhook tokens or
  signing secrets). Imported event sources and rules arrive disabled, and
  imported historical events are never replayed. **Import** validates the file and merges it in
one transaction; importing the same backup twice is harmless, and a memory,
task, note or project you edited locally after the backup was made is not
overwritten. Memory history (current vs. past facts) is included. Older backups import as before. Settings include
the effective installer defaults. If an imported timezone changes, retained
local automations are also rescheduled in that timezone. A backup file is
treated as untrusted: new automations arrive paused, existing automations are
never changed except to pause them, and the model, limits, demo mode,
auto-memory, memory history and agent name settings are kept as they are (the
import result lists any it skipped).

## 10. Update

Merge or push changes to `main`; the Deploy workflow updates the same Worker and
your data stays in place. Installer-based upstream installs use
`npx create-talorys@latest update`, which would replace this fork's features with
the upstream release.

## 11. Troubleshooting

| Problem | Fix |
| --- | --- |
| Installer stopped midway | Re-run the same command; it resumes. |
| "did not pass its health checks yet" | New `workers.dev` deployments can take a short time to become reachable. Re-run. |
| Permission errors | Use an account where you can edit Workers, or a token with the permissions above. |
| Chat says the AI allocation is used up | Wait for the daily reset; or enable Demo mode in Settings → AI. |
| Locked out after failed logins | Wait 15 minutes, or reset the password with the CLI. |

`npx create-talorys@latest doctor` checks everything automatically. More in
[docs/troubleshooting.md](docs/troubleshooting.md).

## Repository layout

```
apps/agent              Worker: Hono API, TalorysAgent, tools, SQLite repositories
apps/web                React + Vite app and static assets; legacy Pages proxy for local dev
packages/shared         Zod schemas, types, recurrence/DST logic, password hashing
packages/create-talorys The one-command installer (npm package)
tests/e2e               Playwright UI tests
tests/smoke             Optional real-account deployment test
docs/                   Architecture, deployment, development, security, troubleshooting
```

## Credits

This fork is maintained by [AnseloOriginal](https://github.com/AnseloOriginal).
Thanks to everyone who has contributed to Talorys:

- [Roc Yu (@rociiu)](https://github.com/rociiu) — creator and upstream maintainer
- [Derek (@KrunchMuffin)](https://github.com/KrunchMuffin) — Node.js 22 requirement, task deletion and
  cancelled-turn fixes, Windows build support
- [Rudy Celekli (@rudycelekli)](https://github.com/rudycelekli) — automation lifecycle, deployment
  verification, and portable backup settings fixes
- [Andrew B (@who)](https://github.com/who) — opt-in semantic recall for memories
- [Mendy Landa (@MendyLanda)](https://github.com/MendyLanda) — single-Worker deployment
- [Michael Tuszynski (@michaeltuszynski)](https://github.com/michaeltuszynski) — untrusted backup import
  handling, daily AI budget accounting, and approvals bound to what was shown
- [김형준 (@wasuphj)](https://github.com/wasuphj) — password policy, recurrence date, and vector
  guard fixes

## License

[MIT](LICENSE)
