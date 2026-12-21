import { describe, expect, it } from "vitest";
import type { Database } from "../src/db/database";
import { SettingsService } from "../src/services/settings";

describe("general Workers AI model", () => {
  it("applies to routes that were following it and keeps custom ones", () => {
    const store = new Map<string, string>();
    const db = {
      one: (_sql: string, key: string) => (store.has(key) ? { value: store.get(key) } : null),
      run: (_sql: string, key: string, value: string) => void store.set(key, value),
    } as unknown as Database;
    const settings = new SettingsService(db);
    settings.update({ aiRouting: { daily_planning: { model: "@cf/custom" } } });
    settings.update({ model: "@cf/new" });
    expect(settings.get().aiRouting.chat.model).toBe("@cf/new");
    expect(settings.get().aiRouting.daily_planning.model).toBe("@cf/custom");
  });
});
