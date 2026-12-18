import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { exec } from "../src/exec";
import { scaffoldProject, templatesDir } from "../src/scaffold";
import { resolveWranglerBin } from "../src/wrangler";

const hasTemplates = existsSync(join(templatesDir(), "version.json"));

/** Validate the generated single-Worker config and static assets with real Wrangler, offline. */
describe.skipIf(!hasTemplates)("generated project with real Wrangler (offline)", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "talorys-real-"));
    scaffoldProject({
      dir,
      workerName: "talorys-abcd1234-agent",
      installationId: "abcd1234",
      version: "0.1.0",
      timezone: "Asia/Shanghai",
      agentName: "Talorys",
    });
  });

  it("Worker config, bundle and static assets pass wrangler deploy --dry-run", async () => {
    const r = await exec(process.execPath, [resolveWranglerBin(), "deploy", "--dry-run", "--outdir", join(dir, "out"), "--config", "wrangler.jsonc"], {
      cwd: join(dir, "agent"),
      env: { WRANGLER_SEND_METRICS: "false" },
      timeoutMs: 180_000,
    });
    const out = r.stdout + r.stderr;
    expect(r.code, out).toBe(0);
    expect(out).toMatch(/env\.TalorysAgent \(TalorysAgent\)\s+Durable Object/);
    expect(out).toMatch(/env\.AI\s+AI/);
    expect(out).toContain("TALORYS_INSTALLATION_ID");
    expect(out).toContain("assets");
    const gzip = Number(out.match(/gzip: ([\d.]+) KiB/)?.[1] ?? "0");
    expect(gzip).toBeGreaterThan(0);
    expect(gzip).toBeLessThan(3 * 1024);
  }, 200_000);
});
