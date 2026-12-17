import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const command = process.platform === "win32" ? "npm.cmd" : "npm";
const script = process.argv.includes("--dev") ? "dev" : "build";
const result = spawnSync(command, ["run", script, "-w", "@talorys/web"], {
  cwd: repositoryRoot,
  stdio: "inherit",
  shell: process.platform === "win32",
});

if (result.error) throw result.error;
process.exit(result.status ?? 1);
