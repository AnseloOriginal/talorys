// Lists (default) or deletes (--delete) Workers left behind by Talorys smoke tests.
// Only matches Workers named talorys-<8 chars>-agent whose agent name is "Smoke".
// Needs CLOUDFLARE_API_TOKEN (Workers Scripts: Edit) and CLOUDFLARE_ACCOUNT_ID.
const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } = process.env;
if (!token || !account) throw new Error("Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.");

const base = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts`;
async function api(path = "", method = "GET") {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}` } });
  const body = await res.json();
  if (!res.ok || !body.success) throw new Error(`${method} ${path}: ${JSON.stringify(body.errors)}`);
  return body.result;
}

const remove = process.argv.includes("--delete");
let found = 0;
for (const { id } of await api()) {
  if (!/^talorys-[a-z][a-z0-9]{7}-agent$/.test(id)) continue;
  const { bindings = [] } = await api(`/${id}/settings`);
  const smoke = bindings.some((b) => b.name === "TALORYS_AGENT_NAME" && b.text === "Smoke");
  if (!smoke) {
    console.log(`keep    ${id} (not a smoke test)`);
    continue;
  }
  found++;
  // force=true also removes the Worker's Durable Object and its data.
  if (remove) await api(`/${id}?force=true`, "DELETE");
  console.log(`${remove ? "deleted" : "would delete"} ${id}`);
}
console.log(`${found} smoke-test Worker(s)${remove ? " deleted." : ". Re-run with --delete to remove them."}`);
