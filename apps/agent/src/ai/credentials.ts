import { EXTERNAL_AI_PROVIDER_IDS, type ExternalAIProviderId } from "@talorys/shared";
import { AppError } from "../api/errors";
import type { Database } from "../db/database";

const VERSION = "v1";
const encoder = new TextEncoder();

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export type ExternalAIProvider = ExternalAIProviderId;

/** Per-installation encrypted API credentials; key material is supplied only as a Worker secret. */
export class AIProviderCredentials {
  private key: Promise<CryptoKey> | null = null;

  constructor(private readonly db: Database, private readonly secret: string | undefined) {}

  get available(): boolean {
    return typeof this.secret === "string" && this.secret.length >= 32;
  }

  assertAvailable(): void {
    if (!this.available) {
      throw new AppError("NOT_CONFIGURED", "AI credential encryption is not configured. Run the Talorys installer update before saving external provider keys.");
    }
  }

  private cryptoKey(): Promise<CryptoKey> {
    this.assertAvailable();
    this.key ??= crypto.subtle
      .importKey("raw", encoder.encode(this.secret), "HKDF", false, ["deriveKey"])
      .then((base) => crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: encoder.encode("talorys-ai-provider"), info: encoder.encode("credential-encryption-v1") },
        base,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      ));
    return this.key;
  }

  async set(provider: ExternalAIProvider, apiKey: string): Promise<void> {
    const clean = apiKey.trim();
    if (clean.length < 12 || clean.length > 512) throw new AppError("VALIDATION_ERROR", "The API key must be between 12 and 512 characters.");
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: encoder.encode(provider) },
      await this.cryptoKey(),
      encoder.encode(clean),
    );
    const cipher = `${VERSION}.${b64url(iv)}.${b64url(new Uint8Array(sealed))}`;
    this.db.run(
      `INSERT INTO tal_ai_provider_credentials (provider, ciphertext, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(provider) DO UPDATE SET ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`,
      provider, cipher, new Date().toISOString(),
    );
  }

  async get(provider: ExternalAIProvider): Promise<string | null> {
    const row = this.db.one<{ ciphertext: string }>(`SELECT ciphertext FROM tal_ai_provider_credentials WHERE provider = ?`, provider);
    if (!row) return null;
    const [version, iv, sealed] = row.ciphertext.split(".");
    if (version !== VERSION || !iv || !sealed || !this.available) return null;
    try {
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: fromB64url(iv), additionalData: encoder.encode(provider) },
        await this.cryptoKey(),
        fromB64url(sealed),
      );
      return new TextDecoder().decode(plain);
    } catch {
      return null;
    }
  }

  configured(provider: ExternalAIProvider): boolean {
    return !!this.db.one(`SELECT 1 AS ok FROM tal_ai_provider_credentials WHERE provider = ?`, provider);
  }

  status(): Record<ExternalAIProvider, { configured: boolean; updated_at: string | null }> {
    const rows = this.db.all<{ provider: ExternalAIProvider; updated_at: string }>(`SELECT provider, updated_at FROM tal_ai_provider_credentials`);
    return Object.fromEntries(EXTERNAL_AI_PROVIDER_IDS.map((provider) => {
      const row = rows.find((item) => item.provider === provider);
      return [provider, { configured: !!row, updated_at: row?.updated_at ?? null }];
    })) as Record<ExternalAIProvider, { configured: boolean; updated_at: string | null }>;
  }

  delete(provider: ExternalAIProvider): void {
    this.db.run(`DELETE FROM tal_ai_provider_credentials WHERE provider = ?`, provider);
  }
}
