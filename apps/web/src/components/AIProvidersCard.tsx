import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AI_PROVIDER_IDS,
  AI_PROVIDERS,
  type AICapability,
  type AIProviderId,
  type AIProviderRoute,
  EXTERNAL_AI_PROVIDER_IDS,
  type ExternalAIProviderId,
  type Settings,
} from "@talorys/shared";
import { Badge, Button, Input, Select } from "./ui";
import { useApiMutation } from "../hooks/queries";
import { api } from "../lib/api";
import { Collapsible } from "./Collapsible";

type ProviderStatus = {
  credentials: Record<ExternalAIProviderId, { configured: boolean; updated_at: string | null }>;
  credential_encryption_available: boolean;
};

const PROVIDER_OPTIONS = AI_PROVIDER_IDS.map((id) => <option key={id} value={id}>{AI_PROVIDERS[id].name}</option>);

type Fallback = { provider: AIProviderId | ""; model: string };
const fallbackSlots = (route: AIProviderRoute): Fallback[] => [0, 1].map((i) => route.fallback[i] ?? { provider: "", model: "" });

const CAPABILITIES: { id: AICapability; label: string; description: string }[] = [
  { id: "chat", label: "General chat", description: "Normal conversations, assistant tool use and IELTS Coach." },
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
  const [fallbacks, setFallbacks] = useState<Fallback[]>(() => fallbackSlots(current));
  useEffect(() => {
    setDraft(current);
    setFallbacks(fallbackSlots(current));
  }, [current]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(current)
    || JSON.stringify(fallbacks) !== JSON.stringify(fallbackSlots(current));
  const incomplete = fallbacks.some((f) => f.provider && !f.model.trim());
  const setFallback = (index: number, value: Fallback) => setFallbacks(fallbacks.map((f, i) => (i === index ? value : f)));
  const save = () => onSave({
    ...draft,
    fallback: fallbacks.flatMap((f) => (f.provider && f.model.trim() ? [{ provider: f.provider, model: f.model.trim() }] : [])),
  });
  return (
    <Collapsible id={`route-${capability.id}`} title={capability.label} summary={`${AI_PROVIDERS[current.provider].label}: ${current.model}`}>
    <div className="space-y-3 p-4">
      <p className="text-xs text-fg-muted">{capability.description}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1.5 text-xs text-fg-muted">
          Primary provider
          <Select value={draft.provider} onChange={(e) => {
            const provider = e.target.value as AIProviderId;
            // A model ID only means something to its own provider.
            setDraft({ ...draft, provider, model: provider === current.provider ? current.model : AI_PROVIDERS[provider].defaultModel });
          }}>
            {PROVIDER_OPTIONS}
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
      {fallbacks.map((fallback, index) => {
        const label = index === 0 ? "Fallback" : "Second fallback";
        return (
          <div key={index} className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1.5 text-xs text-fg-muted">
              {label} provider
              <Select value={fallback.provider} onChange={(e) => {
                const provider = e.target.value as AIProviderId | "";
                setFallback(index, { provider, model: provider ? AI_PROVIDERS[provider].defaultModel : "" });
              }}>
                <option value="">No fallback</option>
                {PROVIDER_OPTIONS}
              </Select>
            </label>
            <label className="block space-y-1.5 text-xs text-fg-muted">
              {label} model ID
              <Input value={fallback.model} onChange={(e) => setFallback(index, { ...fallback, model: e.target.value })} maxLength={160} disabled={!fallback.provider} placeholder="Fallback model" />
            </label>
          </div>
        );
      })}
      <div className="flex justify-end">
        <Button size="sm" variant="outline" disabled={!dirty || !draft.model.trim() || incomplete} onClick={save}>Save routing</Button>
      </div>
    </div>
    </Collapsible>
  );
}

function ProviderCredential({
  provider,
  label,
  configured,
  placeholder,
  testModelPlaceholder,
}: {
  provider: ExternalAIProviderId;
  label: string;
  configured: boolean;
  placeholder: string;
  testModelPlaceholder: string;
}) {
  const [apiKey, setApiKey] = useState("");
  const [testModel, setTestModel] = useState("");
  const [testResult, setTestResult] = useState("");
  const model = testModel.trim() || AI_PROVIDERS[provider].defaultModel;
  // Saving a key does not change routing, so offer to switch every feature in one step.
  const useEverywhere = useApiMutation(
    () => api("/settings", {
      method: "PATCH",
      body: { aiRouting: Object.fromEntries(CAPABILITIES.map(({ id }) => [id, { provider, model }])) },
    }),
    { invalidate: [["settings"], ["ai-providers"]], success: `All AI features now use ${label}` },
  );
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
    () => api<{ response: string }>(`/ai-providers/${provider}/test`, { method: "POST", body: { model } }),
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
        <Button size="sm" variant="outline" disabled={!configured} loading={test.isPending} onClick={() => { setTestResult(""); test.mutate(undefined); }}>Test connection</Button>
        <Button size="sm" disabled={!configured} loading={useEverywhere.isPending} onClick={() => useEverywhere.mutate(undefined)}>Use for all features</Button>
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
        <p className="mt-1 text-xs leading-5 text-fg-muted">Add API keys for the providers you use, then choose a provider and model independently for each capability. Temporary failures are retried before a fallback is used.</p>
      </div>
      {status.data && !status.data.credential_encryption_available && (
        <p className="border-b border-border bg-warning-soft px-5 py-3 text-xs text-fg-muted">Credential encryption is not set up on this deployment. Run the Talorys installer update before saving external API keys.</p>
      )}
      <div className="grid gap-3 p-4 sm:grid-cols-2">
        {EXTERNAL_AI_PROVIDER_IDS.map((id) => (
          <ProviderCredential
            key={id}
            provider={id}
            label={AI_PROVIDERS[id].name}
            configured={status.data?.credentials[id]?.configured ?? false}
            placeholder={AI_PROVIDERS[id].keyPlaceholder ?? "Paste API key"}
            testModelPlaceholder={`e.g. ${AI_PROVIDERS[id].defaultModel}`}
          />
        ))}
      </div>
      <div className="border-t border-border px-5 py-3">
        <h4 className="text-sm font-semibold">Capability routing</h4>
        <p className="mt-1 text-xs text-fg-muted">A fallback also takes over when a key is rejected, a model is missing or a quota is used up. Completed tool actions are never repeated.</p>
      </div>
      {status.isLoading ? <div className="p-5 text-sm text-fg-muted">Loading provider settings…</div> : (
        <div className="space-y-2 p-3">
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
