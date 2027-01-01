import { describe, expect, it } from "vitest";
import { bearer, inAgent } from "./helpers";

const rpc = (method: string, params: unknown = {}) => ({
  method: "POST",
  body: { jsonrpc: "2.0", id: 1, method, params },
  headers: { accept: "application/json, text/event-stream" },
});

describe("MCP server at /api/connect", () => {
  it("serves tools by token scope and never offers deletions", async () => {
    const tokens = await inAgent(async (agent) => {
      agent.services.remote.setEnabled(true);
      const read = await agent.services.remote.create({ name: "r" });
      const write = await agent.services.remote.create({ name: "w", scope: "write" });
      return { read: read.token, write: write.token };
    });
    const names = async (token: string) => {
      const res = await bearer(token).call("/api/connect", rpc("tools/list"));
      return ((await res.json()) as any).result.tools.map((t: { name: string }) => t.name);
    };
    const readable = await names(tokens.read);
    expect(readable).toContain("get_project");
    expect(readable).not.toContain("create_task");
    const writable = await names(tokens.write);
    expect(writable).toContain("create_task");
    expect(writable.filter((n: string) => n.startsWith("delete_"))).toEqual([]);

    const call = rpc("tools/call", { name: "create_project", arguments: { name: "From Claude" } });
    const ok = (await (await bearer(tokens.write).call("/api/connect", call)).json()) as any;
    expect(ok.result.isError).toBeUndefined();
    const no = (await (await bearer(tokens.read).call("/api/connect", call)).json()) as any;
    expect(no.result.isError).toBe(true);
    expect((await bearer("tal_wrong").call("/api/connect", rpc("tools/list"))).status).toBe(401);
  });
});
