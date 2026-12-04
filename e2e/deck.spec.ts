import { expect, test } from "@playwright/test";

const preview = "/?preview=deck";
const previewStorage = "ai-news-deck.preview.v1";
const first = "A new way to teach robots to handle delicate objects";
const second = "Libraries try simpler tools for finding local records";

test("desktop feed preserves order, accessible actions, progress and bonus rounds", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(preview);
  const cards = page.getByRole("article");
  const firstCard = page.getByRole("article", { name: first, exact: true });
  const secondCard = page.getByRole("article", { name: second, exact: true });
  await expect(cards).toHaveCount(10);
  await expect(cards.first()).toHaveAccessibleName(first);
  await expect(cards.nth(1)).toHaveAccessibleName(second);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("desktop.png") });
  await firstCard.getByText("Also covered by 2 sites").click();
  await expect(firstCard.getByRole("link", { name: "Example Journal" })).toBeVisible();
  await firstCard.getByText("Why it matters").click();
  await expect(secondCard.getByText("Why it matters")).toHaveCount(0);
  await expect(firstCard.locator('[data-verdict="read"]')).toBeVisible();
  await expect(secondCard.locator('[data-verdict="skim"]')).toBeVisible();
  await expect(page.locator('[data-verdict="skip"]').first()).toBeAttached();

  const save = secondCard.getByRole("button", { name: "Save", exact: true });
  await save.focus();
  await page.keyboard.press("Space");
  await expect(save).toHaveAttribute("aria-pressed", "true");
  await expect(firstCard.getByRole("button", { name: "Save", exact: true })).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Space");
  await expect(save).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Space");
  const more = secondCard.getByRole("button", { name: "More" });
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "More about this story" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();

  await page.getByRole("button", { name: "Give me 5 more" }).click();
  await expect(cards).toHaveCount(15);
  await expect(cards.nth(10).getByRole("heading")).toBeFocused();
  await firstCard.scrollIntoViewIfNeeded();
  await expect(firstCard.getByRole("heading")).toBeInViewport();
  await firstCard.getByRole("button", { name: "Mute" }).click();
  await page.getByRole("button", { name: "Mute Research and breakthroughs" }).click();
  await expect(firstCard).toHaveCount(0);
  await expect(secondCard).toHaveCount(1);
  await page.getByRole("button", { name: "Preferences" }).click();
  await page.getByRole("radio", { name: "5", exact: true }).check();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(cards).toHaveCount(5);
  await page.reload();
  await expect(cards).toHaveCount(5);
  await expect(save).toHaveAttribute("aria-pressed", "true");

  await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "{}").day?.seen.length, previewStorage)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Give me 5 more" }).click();
  await expect(cards).toHaveCount(10);
  await page.getByRole("button", { name: "Preferences" }).click();
  await page.getByRole("button", { name: "Reset Preview Progress" }).click();
  await expect(cards).toHaveCount(5);
  await expect(save).toHaveAttribute("aria-pressed", "true");
  await expect(firstCard).toHaveCount(0);
});

test("mobile shows ten cards in one column and works with reduced motion and blocked storage", async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 375, height: 812 },
    isMobile: true, hasTouch: true, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(window, "localStorage", { get() { throw new DOMException("Blocked", "SecurityError"); } });
    });
    await page.goto(preview);
    const cards = page.getByRole("article");
    await expect(cards).toHaveCount(10);
    await expect(cards.first().getByRole("heading", { name: first })).toBeVisible();
    await expect(page.locator(".robot-arm.right").first()).toHaveCSS("animation-name", "none");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect((await cards.first().boundingBox())?.x).toBe((await cards.last().boundingBox())?.x);
    await page.screenshot({ path: testInfo.outputPath("mobile.png") });
    await cards.last().getByRole("button", { name: "Save", exact: true }).tap();
    await expect(cards.last().getByRole("button", { name: "Save", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(cards.first().getByRole("button", { name: "Save", exact: true })).toHaveAttribute("aria-pressed", "false");
    await page.getByRole("link", { name: "Back to top" }).tap();
    await expect(cards.first().getByRole("heading")).toBeInViewport();
  } finally {
    await context.close();
  }
});

test("the regular homepage renders pending, empty and error using mocked reads", async ({ page }) => {
  let mode: "error" | "pending" | "final" = "error";
  let releaseRequest: (() => void) | undefined;
  const delayed = new Promise<void>((resolve) => { releaseRequest = resolve; });
  await page.route("**/api/v1/digest?**", async (route) => {
    const current = mode;
    if (current === "error") {
      await delayed;
      await route.fulfill({ status: 503, json: { error: { code: "service_unavailable" } } });
    } else {
      await route.fulfill({ json: { digest_date: "2026-11-30", state: current, stories: [] } });
    }
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Loading today’s deck" })).toBeVisible();
  releaseRequest?.();
  await expect(page.getByRole("heading", { name: "Couldn’t load the deck" })).toBeVisible();
  mode = "pending";
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Today’s deck isn’t ready yet" })).toBeVisible();
  mode = "final";
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByRole("heading", { name: "No stories in today’s deck" })).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(0);
});
