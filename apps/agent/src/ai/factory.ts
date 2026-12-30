import { AI_PROVIDERS, type ExternalAIProviderId } from "@talorys/shared";
import { AnthropicProvider } from "./anthropic";
import type { BaseProvider } from "./base";
import { OpenAICompatibleProvider } from "./openai-compatible";

/** Builds a key-based provider from its registry entry. */
export function externalProvider(id: ExternalAIProviderId, model: string, apiKey: string): BaseProvider {
  const info = AI_PROVIDERS[id];
  return info.protocol === "anthropic"
    ? new AnthropicProvider(id, model, apiKey, info.baseUrl!, info.minOutputTokens)
    : new OpenAICompatibleProvider(id, model, apiKey, info.baseUrl!, info.minOutputTokens);
}
