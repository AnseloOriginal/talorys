import { expect, test } from "@playwright/test";

test("chat usage popover supports keyboard, dismissal and settings @mobile", async ({ page }) => {
  // Keep this interaction test deterministic: usage accounting has its own API/service tests.
  await page.route("**/api/usage", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      day: "2026-12-20",
      today: {
        ai_requests: 2, input_tokens_reported: 0, output_tokens_reported: 0,
        input_tokens_estimated: 0, output_tokens_estimated: 0, input_tokens_legacy: 0,
        output_tokens_legacy: 0, tool_calls: 0, scheduled_ai_runs: 0, ai_errors: 0,
        embedding_requests: 0, neurons_estimate: null, cost_usd_estimate: null,
        priced_calls: 0, unpriced_calls: 0, mock_calls: 0,
      },
      last_7_days: {
        ai_requests: 2, input_tokens_reported: 0, output_tokens_reported: 0,
        input_tokens_estimated: 0, output_tokens_estimated: 0, input_tokens_legacy: 0,
        output_tokens_legacy: 0, tool_calls: 0, scheduled_ai_runs: 0, ai_errors: 0,
        embedding_requests: 0, neurons_estimate: null, cost_usd_estimate: null,
        priced_calls: 0, unpriced_calls: 0, mock_calls: 0,
      },
      limits: { maxAiRequestsPerDay: 100, maxScheduledAiRunsPerDay: 10 },
      model: "test-model",
      note: "Test usage report.",
      dashboard_url: "https://dash.cloudflare.com/",
      pricing: { source_url: "https://developers.cloudflare.com/workers-ai/platform/pricing/", as_of: "2026-12-20", usd_per_1000_neurons: 0.011 },
    }),
  }));
  await page.goto("/");
  await page.getByPlaceholder("Owner password").fill(process.env.TALORYS_DEV_PASSWORD || "talorys-dev-password");
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("link", { name: "Ask Talorys", exact: true })).toBeVisible();
  await page.goto("/chat");
  const trigger = page.getByRole("button", { name: "AI usage", exact: true });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const popup = page.getByRole("dialog", { name: "AI usage today" });
  await expect(popup.getByRole("progressbar")).toBeVisible();
  await expect(popup).toContainText("Resets at 00:00 UTC");
  await expect(popup).toContainText("Tokens");
  await expect(popup).toContainText("Est. cost");
  const bounds = await popup.boundingBox();
  expect(bounds?.x).toBeGreaterThanOrEqual(0);
  expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.getByRole("textbox", { name: "Message", exact: true }).click();
  await expect(popup).toHaveCount(0);
  await trigger.click();
  await popup.getByRole("link", { name: "View usage & limits" }).click();
  await expect(page.getByRole("tab", { name: "AI", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { name: "Usage", exact: true })).toBeVisible();
});
