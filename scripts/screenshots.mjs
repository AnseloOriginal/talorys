// Captures README screenshots from a fresh local stack (mock AI, sample data).
// Usage: node scripts/screenshots.mjs   (writes docs/screenshots/*.png)
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "docs/screenshots");
const BASE = "http://localhost:5173";
const PASSWORD = process.env.TALORYS_DEV_PASSWORD || "talorys-dev-password";
mkdirSync(out, { recursive: true });

const server = spawn("sh", ["-c", "node scripts/dev-setup.mjs && node scripts/ensure-dist.mjs && node scripts/e2e-server.mjs"], {
  cwd: root,
  stdio: "ignore",
  detached: true,
});
const stop = () => {
  try {
    process.kill(-server.pid, "SIGTERM");
  } catch {}
};
process.on("exit", stop);

async function waitForServer() {
  for (let i = 0; i < 240; i++) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("Local stack did not start");
}

async function seed(request) {
  const post = async (path, data) => {
    const res = await request.post(`/api${path}`, { data, headers: { "x-talorys-request": "1", origin: BASE } });
    if (!res.ok()) throw new Error(`${path}: ${res.status()} ${await res.text()}`);
    return res.json();
  };
  const day = (n, h = 9) => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + n);
    d.setUTCHours(h, 0, 0, 0);
    return d.toISOString();
  };
  const put = async (path, data) => {
    const res = await request.put(`/api${path}`, { data, headers: { "x-talorys-request": "1", origin: BASE } });
    if (!res.ok()) throw new Error(`${path}: ${res.status()} ${await res.text()}`);
  };
  const home = (await post("/projects", { name: "Home renovation", description: "Kitchen and garden updates" })).project.id;
  const app = (await post("/projects", { name: "Portfolio website", description: "Redesign and relaunch" })).project.id;
  const run = (await post("/projects", { name: "Half marathon", description: "Training for May" })).project.id;
  const milestone = async (project, name, days) => (await post(`/projects/${project}/milestones`, { name, due_at: day(days) })).milestone.id;
  const kitchen = await milestone(home, "Kitchen ready", 14);
  const garden = await milestone(home, "Garden planted", 45);
  for (const t of [
    { title: "Call the plumber about the kitchen sink", priority: "high", due_at: day(0, 22), project_id: home, milestone_id: kitchen },
    { title: "Choose cabinet handles", priority: "medium", project_id: home, milestone_id: kitchen },
    { title: "Order seeds for the spring garden", priority: "medium", due_at: day(3), project_id: home, milestone_id: garden },
    { title: "Draft the case study page", priority: "high", due_at: day(2), project_id: app },
    { title: "Pick project photos", priority: "medium", project_id: app },
    { title: "Easy 8 km run", priority: "medium", due_at: day(0, 20), project_id: run },
    { title: "Review quarterly budget", priority: "medium", due_at: day(0, 23) },
    { title: "Book dentist appointment", priority: "low", due_at: day(1) },
    { title: "Renew passport", priority: "high", due_at: day(10) },
  ])
    await post("/tasks", t);
  const days = {};
  for (const [i, d] of ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].entries())
    days[d] = { core: i % 2 ? home : app, extras: i === 4 || i === 1 ? [run] : [] };
  days.fri = { core: app, extras: [home] };
  await put("/productivity/week", { anchors: [], days });

  const id = () => crypto.randomUUID();
  const account = id();
  await post("/finance/accounts", { id: account, name: "Main account", kind: "bank", currency: "NGN", opening_balance_minor: 25000000 });
  for (const [kind, amount, description, category] of [
    ["income", 65000000, "Salary", "income"],
    ["expense", 18000000, "Rent", "housing"],
    ["expense", 4500000, "Groceries", "food"],
    ["expense", 1500000, "Transport", "transport"],
  ])
    await post("/finance/transactions", { id: id(), account_id: account, kind, amount_minor: amount, currency: "NGN", description, category, occurred_at: new Date().toISOString() });
  await post("/finance/goals", { id: id(), title: "Emergency fund", target_minor: 150000000, currency: "NGN", saved_minor: 60000000, monthly_contribution_minor: 5000000, target_date: null, linked_bucket_item_id: null });
  await post("/finance/budgets", { id: id(), name: "Food", category: "food", amount_minor: 10000000, currency: "NGN", period: "monthly", starts_on: new Date().toISOString().slice(0, 8) + "01" });

  for (const [name, amount] of [["Rent", 18000000], ["Food", 10000000], ["Transport", 3000000]]) {
    const category = id();
    await post("/finance/categories", { id: category, name, currency: "NGN" });
    await post("/finance/allocations", { id: id(), category_id: category, month: new Date().toISOString().slice(0, 7), amount_minor: amount, currency: "NGN" });
  }

  await post("/bucket-list", { title: "See the northern lights", action: "visit", next_step: "Compare winter trips to Tromsø", estimated_cost: 2500000, currency: "NGN" });
  await post("/bucket-list", { title: "Learn to throw pottery", action: "learn", status: "in_progress", next_step: "Book the Saturday class" });
  await post("/bucket-list", { title: "Build a raised herb bed", action: "build", next_step: "Measure the balcony" });
  for (const m of [
    { content: "Prefers concise answers with bullet points", category: "preference" },
    { content: "Works as a product designer in Berlin", category: "fact" },
    { content: "Training for a half marathon in May", category: "goal" },
    { content: "Allergic to peanuts", category: "fact" },
    { content: "Morning person: plans the day before 8am", category: "habit" },
  ])
    await post("/memories", m);
  await post("/notes", {
    title: "Garden plan",
    content:
      "## Spring planting\n\n- Tomatoes along the south fence\n- Herbs by the kitchen door: basil, thyme, mint\n- Replace the old lavender\n\n> Start seeds indoors in early March.",
  });
  await post("/notes", { title: "Book ideas", content: "- The Design of Everyday Things\n- Four Thousand Weeks" });
  await post("/automations", { name: "Morning task digest", kind: "task_digest", schedule: { type: "daily", time: "07:30" } });
  await post("/automations", { name: "Stretch break", kind: "reminder", message: "Stand up and stretch.", schedule: { type: "weekly", days: [1, 2, 3, 4, 5], time: "15:00" } });
  await post("/automations", { name: "Water the plants", kind: "reminder", message: "Water the balcony plants.", schedule: { type: "weekly", days: [0, 3], time: "19:00" } });
}

try {
  await waitForServer();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const shoot = async (theme, viewport, name, fn) => {
    const ctx = await browser.newContext({ baseURL: BASE, viewport, colorScheme: theme, deviceScaleFactor: 2, timezoneId: "UTC" });
    const page = await ctx.newPage();
    await fn(page);
    await page.waitForTimeout(1200);
    await page.screenshot({ path: join(out, `${name}.png`) });
    await ctx.close();
  };
  const login = async (page) => {
    await page.goto("/");
    await page.getByPlaceholder("Owner password").fill(PASSWORD);
    await page.getByRole("button", { name: "Unlock" }).click();
    await page.getByRole("link", { name: "Ask Talorys", exact: true }).waitFor();
  };

  const desktop = { width: 1280, height: 800 };
  await shoot("light", desktop, "login", (p) => p.goto("/").then(() => p.getByPlaceholder("Owner password").waitFor()));

  const ctx = await browser.newContext({ baseURL: BASE });
  const p0 = await ctx.newPage();
  await login(p0);
  await seed(ctx.request);
  await ctx.close();

  // Opens a page once signed in, waits for `text`, then captures it.
  const page = (name, path, text, theme = "light", viewport = desktop) =>
    shoot(theme, viewport, name, async (p) => {
      await login(p);
      await p.goto(path);
      if (text) await p.getByText(text).first().waitFor();
    });

  await page("today", "/today", "Call the plumber about the kitchen sink");
  await shoot("light", desktop, "chat", async (p) => {
    await login(p);
    await p.goto("/chat");
    await p.getByRole("textbox", { name: "Message", exact: true }).fill("add task prepare slides for Monday");
    await p.keyboard.press("Enter");
    await p.getByRole("paragraph").filter({ hasText: 'Added the task "prepare slides for Monday".' }).waitFor();
    // Reload so the capture shows the saved conversation, not a reply still streaming.
    await p.waitForTimeout(3000);
    await p.reload();
    await p.getByRole("paragraph").filter({ hasText: 'Added the task "prepare slides for Monday".' }).waitFor();
  });
  await shoot("light", desktop, "projects", async (p) => {
    await login(p);
    await p.goto("/projects");
    await p.getByText("Home renovation").first().click();
    await p.getByText("Kitchen ready").first().waitFor();
  });
  await page("tasks", "/tasks", "Call the plumber about the kitchen sink");
  await page("week", "/week", "Every open day", "light", { width: 1680, height: 800 });
  await shoot("light", desktop, "planner", async (p) => {
    await login(p);
    await p.goto("/planner");
    await p.getByRole("button", { name: "Generate plan" }).click();
    await p.getByText("Draft the case study page").first().waitFor();
  });
  await page("automations", "/automations", "Morning task digest");
  await shoot("light", desktop, "notes", async (p) => {
    await login(p);
    await p.goto("/notes");
    await p.getByText("Garden plan").first().click();
  });
  await page("memory", "/memory", "Allergic to peanuts", "dark");
  await page("finance", "/finance", "Rent");
  await page("ielts", "/ielts");
  await page("bucket-list", "/bucket-list", "See the northern lights");
  await page("settings", "/settings", null);
  const phone = { width: 390, height: 844 };
  await page("mobile", "/today", "Call the plumber about the kitchen sink", "dark", phone);
  await shoot("light", phone, "mobile-more", async (p) => {
    await login(p);
    await p.getByRole("button", { name: "More", exact: true }).click();
  });
  await browser.close();
  console.log(`Screenshots written to ${out}`);
} finally {
  stop();
}
