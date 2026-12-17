import { syncRequestSchema } from "@talorys/shared";
import { Hono } from "hono";
import type { AppEnv } from "../app";
import { body } from "../middleware";

export const syncRoutes = new Hono<AppEnv>();

syncRoutes.get("/sync/snapshot", (c) => c.json(c.env.agent.readSyncSnapshot()));

syncRoutes.post("/sync", async (c) => {
  const { mutations } = await body(c, syncRequestSchema, 1_300_000);
  return c.json({ results: c.env.agent.applySyncMutations(mutations) });
});
