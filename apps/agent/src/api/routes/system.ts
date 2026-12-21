import { type HealthReport, TALORYS_VERSION, type UsageReport, WEB_SEARCH_KEY_SECRETS, WEB_SEARCH_PROVIDER_NAMES, settingsUpdateSchema } from "@talorys/shared";
import { ValidationError } from "../errors";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app";
import { body } from "../middleware";
import { schemaVersion } from "../../db/migrations";
import { exportData, importData } from "../../services/backup";
import { WORKERS_AI_PRICING } from "../../ai/pricing";
import { checkForUpdate } from "../../services/update-check";
import { OpenAICompatibleProvider } from "../../ai/openai-compatible";

export const systemRoutes = new Hono<AppEnv>();

/**
 * Non-inference health check used by the installer and monitoring.
 * Verifies storage and configuration without calling Workers AI. The route is public, so the
 * exact version and schema (which tell an attacker what a deployment is missing) need a login.
 */
systemRoutes.get("/health", (c) => {
  const s = c.env.agent.services;
  let storage: HealthReport["storage"] = "ok";
  let version = 0;
  try {
    version = schemaVersion(s.db);
    s.db.one(`SELECT count(*) AS n FROM tal_settings`);
  } catch {
    storage = "error";
  }
  const configured = {
    password: s.auth.passwordConfigured(),
    session_secret: (c.env.env.SESSION_SECRET?.length ?? 0) >= 32,
  };
  const signedIn = !!c.get("sessionId") || !!c.get("remote");
  const report: HealthReport = {
    ok: storage === "ok" && s.auth.isConfigured(),
    ...(signedIn ? { version: TALORYS_VERSION, schema_version: version } : {}),
    storage,
    configured,
    ai_binding: !!c.env.env.AI,
    push: s.push.configured(),
    time: new Date().toISOString(),
  };
  return c.json(report, report.ok ? 200 : 503);
});

systemRoutes.get("/settings", (c) => c.json({ settings: c.env.agent.services.settings.get() }));

systemRoutes.patch("/settings", async (c) => {
  const patch = await body(c, settingsUpdateSchema);
  const s = c.env.agent.services;
  const before = s.settings.get();
  const provider = patch.webSearch?.provider;
  if (provider && provider !== "off" && provider !== before.webSearch.provider && !s.webSearch.configured(provider)) {
    throw new ValidationError(`${WEB_SEARCH_PROVIDER_NAMES[provider]} needs an API key first. Set the ${WEB_SEARCH_KEY_SECRETS[provider]} Worker secret.`);
  }
  const settings = s.settings.update(patch);
  if (settings.timezone !== before.timezone) await s.automations.rearmAll();
  if (JSON.stringify(settings.workSchedule) !== JSON.stringify(before.workSchedule) || settings.timezone !== before.timezone) {
    await c.env.agent.refreshDailyPlannerSchedule();
  }
  if (JSON.stringify(settings.weeklyReport) !== JSON.stringify(before.weeklyReport) || settings.timezone !== before.timezone) {
    await c.env.agent.refreshWeeklyReportSchedule();
  }
  if (JSON.stringify(settings.activityWatch) !== JSON.stringify(before.activityWatch)) {
    await c.env.agent.ensureHourlyActivityCategorization();
  }
  if (settings.demoMode !== before.demoMode) {
    s.activity.record("settings.demo_mode", settings.demoMode ? "Demo mode enabled (mock AI)" : "Demo mode disabled");
  }
  const ws = settings.webSearch;
  if (ws.provider !== before.webSearch.provider || ws.policy !== before.webSearch.policy) {
    s.activity.record(
      "settings.web_search",
      ws.provider === "off" ? "Web search turned off" : `Web search on: ${WEB_SEARCH_PROVIDER_NAMES[ws.provider]}, ${ws.policy === "approve" ? "asks before each search" : "searches without asking"}`,
    );
  }
  return c.json({ settings });
});

/** Provider status contains metadata only; API keys never leave the Worker. */
systemRoutes.get("/ai-providers", (c) => {
  const s = c.env.agent.services;
  return c.json({
    credentials: s.aiCredentials.status(),
    credential_encryption_available: s.aiCredentials.available,
    routing: s.settings.get().aiRouting,
  });
});

systemRoutes.put("/ai-providers/:provider", async (c) => {
  const provider = z.enum(["groq", "gemini"]).parse(c.req.param("provider"));
  const { api_key } = await body(c, z.object({ api_key: z.string().min(12).max(512) }));
  const s = c.env.agent.services;
  await s.aiCredentials.set(provider, api_key);
  s.activity.record("ai.provider_key_saved", `Saved encrypted ${provider} API credentials`);
  return c.json({ provider, configured: true, status: s.aiCredentials.status()[provider] });
});

systemRoutes.delete("/ai-providers/:provider", (c) => {
  const provider = z.enum(["groq", "gemini"]).parse(c.req.param("provider"));
  const s = c.env.agent.services;
  s.aiCredentials.delete(provider);
  s.activity.record("ai.provider_key_deleted", `Deleted ${provider} API credentials`);
  return c.json({ provider, configured: false });
});

systemRoutes.post("/ai-providers/:provider/test", async (c) => {
  const provider = z.enum(["groq", "gemini"]).parse(c.req.param("provider"));
  const { model } = await body(c, z.object({ model: z.string().trim().min(1).max(160) }));
  const s = c.env.agent.services;
  const apiKey = await s.aiCredentials.get(provider);
  if (!apiKey) throw new ValidationError(`${provider} API key has not been configured.`);
  const baseUrl = provider === "groq"
    ? "https://api.groq.com/openai/v1"
    : "https://generativelanguage.googleapis.com/v1beta/openai";
  const ai = new OpenAICompatibleProvider(provider, model, apiKey, baseUrl);
  try {
    const result = await ai.generate({
      system: "You are testing an API connection. Reply with the exact word READY.",
      messages: [{ role: "user", content: "Reply READY." }],
      // Reasoning models spend output tokens before writing anything.
      maxOutputTokens: 1024,
      temperature: 0,
      signal: AbortSignal.timeout(20_000),
    });
    s.usage.record(result.usage);
    s.activity.record("ai.provider_test", `Successfully tested ${provider} model ${model}`);
    return c.json({ ok: true, provider, model, response: result.text.slice(0, 80), usage: result.usage });
  } catch (error) {
    s.usage.increment({ ai_errors: 1 });
    s.activity.record("ai.provider_test_failed", `Connection test failed for ${provider} model ${model}`);
    throw new ValidationError(`Connection test failed: ${error instanceof Error ? error.message.slice(0, 300) : "Unknown provider error"}`);
  }
});

/** Which web search providers have a key. The keys themselves never leave the backend. */
systemRoutes.get("/web-search", (c) => c.json(c.env.agent.services.webSearch.status()));

systemRoutes.get("/usage", (c) => {
  const s = c.env.agent.services;
  const settings = s.settings.get();
  const report: UsageReport = {
    day: new Date().toISOString().slice(0, 10),
    today: s.usage.today(),
    last_7_days: s.usage.lastDays(7),
    limits: settings.limits,
    model: settings.model,
    note:
      "Local estimates for this app before Cloudflare's free allocation, not a bill. Tokens marked est. are ~4 characters per token. Embeddings have their own daily cap.",
    dashboard_url: "https://dash.cloudflare.com/?to=/:account/ai/workers-ai",
    pricing: WORKERS_AI_PRICING,
  };
  return c.json(report);
});

systemRoutes.get("/system", (c) => {
  const s = c.env.agent.services;
  return c.json({
    version: TALORYS_VERSION,
    deployed_version: c.env.env.TALORYS_DEPLOYED_VERSION ?? null,
    installation_id: c.env.env.TALORYS_INSTALLATION_ID ?? null,
    schema_version: schemaVersion(s.db),
    ai_binding: !!c.env.env.AI,
    ai_provider: s.settings.get().aiRouting.chat.provider,
    environment: c.env.env.TALORYS_ENV === "development" ? "development" : "production",
  });
});

systemRoutes.get("/system/update", async (c) => {
  const current = c.env.env.TALORYS_DEPLOYED_VERSION ?? TALORYS_VERSION;
  return c.json(await checkForUpdate(c.env.agent.services.settings, current));
});

systemRoutes.get("/activity", (c) => c.json({ activity: c.env.agent.services.activity.list(100) }));

systemRoutes.get("/export", (c) => {
  const backup = exportData(c.env.agent.services);
  c.env.agent.services.activity.record("data.exported", "Exported a backup");
  return new Response(JSON.stringify(backup, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="talorys-backup.json"`,
    },
  });
});

systemRoutes.post("/import", async (c) => {
  const raw = await body(c, z.unknown(), 25 * 1024 * 1024);
  const summary = await importData(c.env.agent.services, raw);
  return c.json({ imported: summary });
});
