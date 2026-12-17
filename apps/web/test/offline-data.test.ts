import { describe, expect, it } from "vitest";
import { canCachePath } from "../src/lib/offline-data";

describe("offline API cache policy", () => {
  it("caches user-visible data while excluding credentials and session endpoints", () => {
    expect(canCachePath("/settings")).toBe(true);
    expect(canCachePath("/conversations/abc")).toBe(true);
    expect(canCachePath("/automations")).toBe(true);
    expect(canCachePath("/auth/session")).toBe(false);
    expect(canCachePath("/remote/tokens")).toBe(false);
    expect(canCachePath("/mcp/servers")).toBe(false);
    expect(canCachePath("/push/key")).toBe(false);
  });
});
