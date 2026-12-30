import type { Page } from "@playwright/test";

const AREA = { Tasks: "Plan", Automations: "Plan", Notes: "Library", Memory: "Library", Events: "Insights" } as const;

/** Opens a page on desktop: its area in the sidebar, then its tab. */
export async function openPage(page: Page, name: keyof typeof AREA) {
  await page.getByRole("navigation", { name: "Main" }).first().getByRole("link", { name: AREA[name], exact: true }).click();
  await page.getByRole("navigation", { name: AREA[name], exact: true }).getByRole("link", { name, exact: true }).click();
}
