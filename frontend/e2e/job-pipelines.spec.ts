import { expect, test, type Page } from "@playwright/test";
import { openColumnFilter } from "./table-filters";

const brand = { id: "pipe-brand", slug: "mockreal", name: "MockReal", brand_name: "MockReal", settings: {}, brand_aliases: [], logo_version: null };
const user = { id: "test-user", name: "Gary", email: "gary@example.com", role: "admin", is_active: true };

const manualRun = {
  run_id: "11111111-1111-1111-1111-111111111111", label: "Manual run", status: "failed", triggered_by: "user",
  total: 3, counts: { queued: 0, running: 0, succeeded: 2, failed: 1, cancelled: 0 }, progress: 83,
  task_types: ["crawl_domain", "suggest_keywords", "sync_rankings"],
  created_at: "2026-11-18T09:00:00Z", started_at: "2026-11-18T09:00:05Z", finished_at: "2026-11-18T09:04:05Z",
  duration_seconds: 240,
};
const scheduledRun = {
  run_id: "22222222-2222-2222-2222-222222222222", label: "Scheduled run", status: "running", triggered_by: "schedule",
  total: 2, counts: { queued: 1, running: 1, succeeded: 0, failed: 0, cancelled: 0 }, progress: 20,
  task_types: ["sync_analytics", "snapshot_scorecard"],
  created_at: "2026-11-18T10:00:00Z", started_at: "2026-11-18T10:00:02Z", finished_at: null, duration_seconds: null,
};

const job = (over: Record<string, unknown>) => ({
  id: "job-1", brand_id: brand.id, task_type: "crawl_domain", params: {}, status: "succeeded", priority: 100,
  progress: 100, progress_message: null, attempts: 1, max_attempts: 3, scheduled_at: "2026-11-18T09:00:00Z",
  started_at: "2026-11-18T09:00:05Z", finished_at: "2026-11-18T09:01:05Z", heartbeat_at: null, worker_id: "w1",
  cancel_requested: false, error: null, result: {}, triggered_by: "user", created_at: "2026-11-18T09:00:00Z",
  run_id: manualRun.run_id, run_label: "Manual run", ...over,
});

const manualJobs = [
  job({ id: "job-crawl" }),
  job({ id: "job-keywords", task_type: "suggest_keywords", finished_at: "2026-11-18T09:02:05Z" }),
  job({ id: "job-rankings", task_type: "sync_rankings", status: "failed", progress: 40, attempts: 3, error: "SerpApi quota exceeded", result: null, finished_at: "2026-11-18T09:04:05Z" }),
];
const scheduledJobs = [
  job({ id: "job-analytics", task_type: "sync_analytics", status: "running", progress: 40, progress_message: "Importing sessions", finished_at: null, run_id: scheduledRun.run_id }),
  job({ id: "job-scorecard", task_type: "snapshot_scorecard", status: "queued", progress: 0, started_at: null, finished_at: null, run_id: scheduledRun.run_id }),
];

async function openJobs(page: Page, options: { runs?: unknown[] } = {}) {
  await page.addInitScript((u) => {
    localStorage.setItem("growos-app", JSON.stringify({ state: { token: "test-token", user: u, brandId: null, theme: "light" }, version: 0 }));
  }, user);
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, "");
    let data: unknown = [];
    if (path === "/meta") data = { auth_required: true };
    else if (path === "/auth/me") data = user;
    else if (path === "/brands") data = [brand];
    else if (path === `/brands/${brand.id}`) data = brand;
    else if (path === "/notifications") data = { unread: 0, items: [] };
    else if (path.endsWith("/jobs/activity")) data = { active: 1 };
    else if (path === `/brands/${brand.id}/job-runs`) data = options.runs ?? [scheduledRun, manualRun];
    else if (path === `/brands/${brand.id}/job-runs/${manualRun.run_id}`) data = manualJobs;
    else if (path === `/brands/${brand.id}/job-runs/${scheduledRun.run_id}`) data = scheduledJobs;
    else if (path.endsWith("/logs")) data = [{ id: 1, ts: "2026-11-18T09:00:06Z", level: "info", message: "Claimed by w1" }];
    await route.fulfill({ json: data });
  });
  await page.goto("/brand/mockreal/jobs");
}

test("Jobs search fits its header filter on narrow screens", async ({ page }) => {
  await openJobs(page);
  await page.setViewportSize({ width: 320, height: 800 });
  const panel = await openColumnFilter(page, "Pipeline");
  const field = panel.getByRole("textbox");
  const submit = panel.getByRole("button", { name: "Search", exact: true });
  for (const width of [320, 427]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(field).toBeVisible();
    const bounds = await panel.boundingBox();
    const button = await submit.boundingBox();
    expect(button!.x + button!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width + 1);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
  }
  await field.fill("Scheduled");
  await submit.click();
  await expect(page.getByText("1 of 2")).toBeVisible();
  await panel.getByRole("button", { name: "Clear filter" }).click();
  await expect(page.getByText("2 of 2")).toBeVisible();
});

test("the jobs page lists pipelines, not single jobs", async ({ page }) => {
  await openJobs(page);
  const rows = page.getByRole("row");
  await expect(page.getByRole("columnheader", { name: "Pipeline" })).toBeVisible();
  await expect(rows.filter({ hasText: "Scheduled run" })).toContainText("0/2 done");  // nothing finished yet
  const manual = rows.filter({ hasText: "Manual run" });
  await expect(manual).toContainText("1 failed");
  await expect(manual).toContainText("4m 00s");
  await expect(manual).toContainText("Website crawl & SEO audit · Suggest keywords · Keyword rankings");
  // The pipeline diagram stays closed until a row is opened.
  await expect(page.getByRole("region", { name: "Job pipeline" })).toHaveCount(0);
});

test("opening a pipeline draws its stages and jobs as boxes", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openJobs(page);
  const toggle = page.getByRole("button", { name: /Manual run/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const pipeline = page.getByRole("region", { name: "Job pipeline" });
  await expect(pipeline.getByRole("heading", { level: 4 })).toHaveCount(3);
  await expect(pipeline.getByRole("heading", { name: /Collect data/ })).toBeVisible();
  await expect(pipeline.getByRole("button", { name: /Website crawl & SEO audit/ })).toContainText("Done in 1m 00s");
  await expect(pipeline.getByRole("button", { name: /Keyword rankings/ })).toContainText("SerpApi quota exceeded");
  await page.screenshot({ path: testInfo.outputPath("pipeline-desktop.png") });

  // Clicking a box opens that job: its status, error and live logs.
  await pipeline.getByRole("button", { name: /Keyword rankings/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("sync_rankings");
  await expect(dialog).toContainText("Attempt 3/3");
  await expect(dialog.getByRole("alert")).toContainText("SerpApi quota exceeded");
  await expect(dialog).toContainText("Claimed by w1");
  await expect(dialog.getByRole("button", { name: "Retry" })).toBeVisible();
});

test("only one pipeline is open at a time and a running one shows progress", async ({ page }) => {
  await openJobs(page);
  await page.getByRole("button", { name: /Manual run/ }).click();
  await expect(page.getByRole("region", { name: "Job pipeline" }).getByRole("button", { name: /Keyword rankings/ })).toBeVisible();
  await page.getByRole("button", { name: /Scheduled run/ }).click();
  const pipeline = page.getByRole("region", { name: "Job pipeline" });
  await expect(pipeline).toHaveCount(1);
  await expect(pipeline.getByRole("button", { name: /Website analytics/ })).toContainText("Importing sessions");
  await expect(pipeline.getByRole("button", { name: /Scorecard snapshot/ })).toContainText("Waiting for a worker");
  await expect(page.getByRole("button", { name: /Manual run/ })).toHaveAttribute("aria-expanded", "false");
});

test("pipelines can be filtered by status, trigger and task name", async ({ page }) => {
  await openJobs(page);
  await expect(page.getByText("2 of 2")).toBeVisible();
  const pipeline = await openColumnFilter(page, "Pipeline");
  const search = pipeline.getByRole("textbox");
  await search.fill("rankings");
  await search.press("Enter");
  await expect(page.getByText("1 of 2")).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "Scheduled run" })).toHaveCount(0);
  await pipeline.getByRole("button", { name: "Clear filter" }).click();
  await page.keyboard.press("Escape");
  const trigger = await openColumnFilter(page, "Trigger");
  await trigger.getByRole("combobox").selectOption("schedule");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("row").filter({ hasText: "Manual run" })).toHaveCount(0);
  const status = await openColumnFilter(page, "Status");
  await status.getByRole("combobox").selectOption("failed");
  await expect(page.getByText("0 of 2")).toBeVisible();
  await status.getByRole("button", { name: "Clear filter" }).click();
  await expect(page.getByText("1 of 2")).toBeVisible();
});

test("a brand with no pipelines says so", async ({ page }) => {
  await openJobs(page, { runs: [] });
  await expect(page.getByText("No jobs yet")).toBeVisible();
  await expect(page.getByRole("region", { name: "Job pipeline" })).toHaveCount(0);
});

test("on a phone the pipeline stacks and still fits the screen", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openJobs(page);
  await page.getByRole("button", { name: /Manual run/ }).click();
  const pipeline = page.getByRole("region", { name: "Job pipeline" });
  await expect(pipeline.getByRole("button", { name: /Keyword rankings/ })).toBeVisible();
  expect(await pipeline.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("pipeline-mobile.png"), fullPage: true });
});
