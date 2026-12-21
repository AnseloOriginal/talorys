import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AICapability, AIProviderRoute, Settings } from "@talorys/shared";
import { Badge, Button, Input, Select } from "./ui";
import { useApiMutation } from "../hooks/queries";
import { api } from "../lib/api";

type ProviderId = "workers-ai" | "groq" | "gemini";
type ProviderStatus = {
  credentials: Record<"groq" | "gemini", { configured: boolean; updated_at: string | null }>;
  credential_encryption_available: boolean;
};

const PROVIDERS: { id: ProviderId; label: string }[] = [
  { id: "workers-ai", label: "Cloudflare Workers AI" },
  { id: "groq", label: "Groq" },
  { id: "gemini", label: "Google Gemini" },
];

const CAPABILITIES: { id: AICapability; label: string; description: string }[] = [
  { id: "chat", label: "General chat", description: "Normal conversations and assistant tool use." },
  { id: "project_planning", label: "Project and task planning", description: "Create projects, milestones, tasks and subtasks from a goal." },
  { id: "daily_planning", label: "Daily planning", description: "Select and schedule work for today and tomorrow." },
  { id: "automations", label: "Scheduled automations", description: "AI-powered routines and scheduled assistant prompts." },
  { id: "memory_checks", label: "Memory checks", description: "Resolve possible conflicts or updates in saved memories." },
  { id: "event_classification", label: "Event classification", description: "Classify incoming external events." },
  { id: "activity_categorization", label: "Activity categorization", description: "Match ActivityWatch records to your projects, milestones and tasks." },
];

function CapabilityRoute({
  capability,
  current,
  onSave,
}: {
  capability: (typeof CAPABILITIES)[number];
  current: AIProviderRoute;
  onSave: (route: AIProviderRoute) => void;
}) {
  const [draft, setDraft] = useState<AIProviderRoute>(current);
  const [fallbackProvider, setFallbackProvider] = useState<ProviderId | "">(
    current.fallback[0]?.provider ?? "",
  );
  const [fallbackModel, setFallbackModel] = useState(current.fallback[0]?.model ?? "");
  useEffect(() => {
    setDraft(current);
    setFallbackProvider(current.fallback[0]?.provider ?? "");
    setFallbackModel(current.fallback[0]?.model ?? "");
  }, [current]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(current)
    || fallbackProvider !== (current.fallback[0]?.provider ?? "")
    || fallbackModel !== (current.fallback[0]?.model ?? "");
  const save = () => onSave({
    ...draft,
    fallback: fallbackProvider && fallbackModel.trim()
      ? [{ provider: fallbackProvider, model: fallbackModel.trim() }]
      : [],
  });
  return (
    <div className="space-y-3 border-b border-border px-4 py-4 last:border-b-0">
      <div>
        <h4 className="text-sm font-medium">{capability.label}</h4>
        <p className="mt-0.5 text-xs text-fg-muted">{capability.description}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1.5 text-xs text-fg-muted">
          Primary provider
          <Select value={draft.provider} onChange={(e) => setDraft({ ...draft, provider: e.target.value as ProviderId })}>
            {PROVIDERS.map((provider) => <option key={provider.id} value={provider.id}>{provider.label}</option>)}
          </Select>
        </label>
        <label className="block space-y-1.5 text-xs text-fg-muted">
          Model ID
          <Input value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} maxLength={160} />
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1.5 text-xs text-fg-muted">
          Retries after temporary failure
          <Input type="number" min={0} max={5} value={draft.retries} onChange={(e) => setDraft({ ...draft, retries: Math.min(5, Math.max(0, Number(e.target.value) || 0)) })} />
        </label>
        <label className="block space-y-1.5 text-xs text-fg-muted">
          Initial retry delay (milliseconds)
          <Input type="number" min={100} max={10000} step={100} value={draft.retryDelayMs} onChange={(e) => setDraft({ ...draft, retryDelayMs: Math.min(10000, Math.max(100, Number(e.target.value) || 100)) })} />
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1.5 text-xs text-fg-muted">
          Fallback provider
          <Select value={fallbackProvider} onChange={(e) => setFallbackProvider(e.target.value as ProviderId | "")}>
            <option value="">No fallback</option>
            <option value="workers-ai">Cloudflare Workers AI</option>
            <option value="groq">Groq</option>
            <option value="gemini">Google Gemini</option>
          </Select>
        </label>
        <label className="block space-y-1.5 text-xs text-fg-muted">
          Fallback model ID
          <Input value={fallbackModel} onChange={(e) => setFallbackModel(e.target.value)} maxLength={160} disabled={!fallbackProvider} placeholder="Fallback model" />
        </label>
      </div>
      <div className="flex justify-end">
        <Button size="sm" variant="outline" disabled={!dirty || !draft.model.trim() || (!!fallbackProvider && !fallbackModel.trim())} onClick={save}>Save routing</Button>
      </div>
    </div>
  );
}

function ProviderCredential({
  provider,
  label,
  configured,
  placeholder,
  testModelPlaceholder,
}: {
  provider: "groq" | "gemini";
  label: string;
  configured: boolean;
  placeholder: string;
  testModelPlaceholder: string;
}) {
  const [apiKey, setApiKey] = useState("");
  const [testModel, setTestModel] = useState("");
  const [testResult, setTestResult] = useState("");
  const save = useApiMutation(
    () => api(`/ai-providers/${provider}`, { method: "PUT", body: { api_key: apiKey } }),
    {
      invalidate: [["ai-providers"]],
      success: `${label} key saved securely`,
      onSuccess: () => { setApiKey(""); setTestResult(""); },
    },
  );
  const remove = useApiMutation(
    () => api(`/ai-providers/${provider}`, { method: "DELETE" }),
    {
      invalidate: [["ai-providers"], ["settings"]],
      success: `${label} key removed`,
      onSuccess: () => { setApiKey(""); setTestResult(""); },
    },
  );
  const test = useApiMutation(
    () => api<{ response: string }>(`/ai-providers/${provider}/test`, { method: "POST", body: { model: testModel.trim() } }),
    {
      onSuccess: (result) => setTestResult(`Connected successfully: ${result.response}`),
      onError: (error) => setTestResult(error instanceof Error ? error.message : "Connection test failed."),
    },
  );
  return (
    <div className="rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium">{label}</div>
        <Badge tone={configured ? "success" : "neutral"}>{configured ? "API key configured" : "Not configured"}</Badge>
      </div>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <Input type="password" autoComplete="new-password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={placeholder} aria-label={`${label} API key`} />
        <Button size="sm" disabled={apiKey.trim().length < 12} loading={save.isPending} onClick={() => save.mutate(undefined)}>Save key</Button>
        {configured && <Button size="sm" variant="danger" loading={remove.isPending} onClick={() => remove.mutate(undefined)}>Remove</Button>}
      </div>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <Input value={testModel} onChange={(e) => setTestModel(e.target.value)} placeholder={testModelPlaceholder} aria-label={`${label} test model`} />
        <Button size="sm" variant="outline" disabled={!configured || !testModel.trim()} loading={test.isPending} onClick={() => { setTestResult(""); test.mutate(undefined); }}>Test connection</Button>
      </div>
      {testResult && <p role="status" className="mt-2 text-xs text-fg-muted">{testResult}</p>}
    </div>
  );
}

export function AIProvidersCard({ settings }: { settings: Settings }) {
  const status = useQuery({
    queryKey: ["ai-providers"],
    queryFn: () => api<ProviderStatus>("/ai-providers"),
  });
  const saveRouting = useApiMutation(
    ({ capability, route }: { capability: AICapability; route: AIProviderRoute }) =>
      api("/settings", { method: "PATCH", body: { aiRouting: { [capability]: route } } }),
    { invalidate: [["settings"], ["ai-providers"]], success: "AI routing saved" },
  );
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-surface">
      <div className="border-b border-border px-5 py-4">
        <h3 className="text-sm font-semibold">AI providers and routing</h3>
        <p className="mt-1 text-xs leading-5 text-fg-muted">Configure Groq and Gemini keys, then choose a provider and model independently for each capability. Temporary congestion is retried before the fallback is used.</p>
      </div>
      {status.data && !status.data.credential_encryption_available && (
        <p className="border-b border-border bg-warning-soft px-5 py-3 text-xs text-fg-muted">Credential encryption is not set up on this deployment. Run the Talorys installer update before saving external API keys.</p>
      )}
      <div className="grid gap-3 p-4 sm:grid-cols-2">
        <ProviderCredential
          provider="groq"
          label="Groq"
          configured={status.data?.credentials.groq.configured ?? false}
          placeholder="Paste Groq API key"
          testModelPlaceholder="e.g. openai/gpt-oss-120b"
        />
        <ProviderCredential
          provider="gemini"
          label="Google Gemini"
          configured={status.data?.credentials.gemini.configured ?? false}
          placeholder="Paste Gemini API key"
          testModelPlaceholder="e.g. gemini-3.5-flash-lite"
        />
      </div>
      <div className="border-t border-border px-5 py-3">
        <h4 className="text-sm font-semibold">Capability routing</h4>
        <p className="mt-1 text-xs text-fg-muted">Fallback only occurs for temporary failures. Once a response or tool action starts, Talorys keeps that provider for the turn to prevent duplicate actions.</p>
      </div>
      {status.isLoading ? <div className="p-5 text-sm text-fg-muted">Loading provider settings…</div> : (
        <div className="divide-y divide-border">
          {CAPABILITIES.map((capability) => (
            <CapabilityRoute
              key={capability.id}
              capability={capability}
              current={settings.aiRouting[capability.id]}
              onSave={(route) => saveRouting.mutate({ capability: capability.id, route })}
            />
          ))}
        </div>
      )}
    </section>
  );
}
