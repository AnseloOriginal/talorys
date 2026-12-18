import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CliError } from "./errors";
import { generateAgentConfig, toJsonc } from "./config";
import { MANIFEST_FILE } from "./manifest";

export interface TemplateInfo {
  version: string;
  built_at: string;
}

export function templatesDir(): string {
  if (process.env.TALORYS_TEMPLATES_DIR) return process.env.TALORYS_TEMPLATES_DIR;
  return join(dirname(fileURLToPath(import.meta.url)), "..", "templates");
}

export function readTemplateInfo(dir = templatesDir()): TemplateInfo {
  const path = join(dir, "version.json");
  if (!existsSync(path)) {
    throw new CliError("This copy of create-talorys is missing its deployment templates.", "Reinstall with `npx create-talorys@latest`.");
  }
  return JSON.parse(readFileSync(path, "utf8")) as TemplateInfo;
}

export function assertSafeTarget(dir: string): "new" | "existing" {
  if (!existsSync(dir)) return "new";
  if (existsSync(join(dir, MANIFEST_FILE))) return "existing";
  const entries = readdirSync(dir).filter((e) => e !== ".DS_Store");
  if (entries.length === 0) return "new";
  throw new CliError(
    `${dir} already exists and is not a Talorys installation.`,
    "Choose another directory with `--dir <path>` so nothing unrelated is overwritten.",
  );
}

export interface ScaffoldInput {
  dir: string;
  workerName: string;
  installationId: string;
  version: string;
  timezone: string;
  agentName: string;
  semanticDefault?: boolean;
}

/** Writes a prebuilt Worker bundle, static frontend assets and one Wrangler config. */
export function scaffoldProject(input: ScaffoldInput, templates = templatesDir()): void {
  const { dir } = input;
  mkdirSync(join(dir, "agent"), { recursive: true });
  mkdirSync(join(dir, "web"), { recursive: true });

  cpSync(join(templates, "agent", "worker.js"), join(dir, "agent", "worker.js"));
  rmSync(join(dir, "web", "dist"), { recursive: true, force: true });
  cpSync(join(templates, "web", "dist"), join(dir, "web", "dist"), { recursive: true });

  writeFileSync(
    join(dir, "agent", "wrangler.jsonc"),
    toJsonc(generateAgentConfig({
      workerName: input.workerName,
      installationId: input.installationId,
      version: input.version,
      timezone: input.timezone,
      agentName: input.agentName,
      semanticDefault: input.semanticDefault,
    })),
  );
  writeFileSync(join(dir, ".gitignore"), ".wrangler/\nnode_modules/\n");
  writeFileSync(join(dir, "README.md"), projectReadme(input));
}

function projectReadme(input: ScaffoldInput): string {
  return [
    "# Your Talorys deployment",
    "",
    "This directory was created by `create-talorys` and identifies your deployment",
    "`" + input.installationId + "`. Keep it — it contains no secrets, but the",
    "installer uses `talorys.json` to find your Cloudflare resources.",
    "",
    "| Resource | Name |",
    "| --- | --- |",
    "| Worker (frontend + API + storage) | `" + input.workerName + "` |",
    "",
    "Commands (run inside this directory):",
    "",
    "- `npx create-talorys@latest update` — update to the latest version (keeps all data)",
    "- `npx create-talorys@latest status` — show deployment status",
    "- `npx create-talorys@latest doctor` — diagnose problems",
    "- `npx create-talorys@latest reset-password` — set a new owner password",
    "",
    "Your app is served directly from the Worker's `workers.dev` URL. Your data lives",
    "in a Durable Object inside your Cloudflare account, not in this folder.",
    "Use Settings → Privacy → Export in the app to download a backup.",
    "",
  ].join("\\n");
}
