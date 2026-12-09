import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { chooseColumnOption, openColumnFilter } from "./table-filters";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZfoAAAAASUVORK5CYII=", "base64");

const mockreal = { id: "mockreal-id", slug: "mockreal", website_url: "https://mockreal.com/", name: "MockReal", brand_name: "MockReal", description: "Practice interviews with confidence", brand_aliases: [], settings: {}, default_language: "en", default_country: "US", created_at: "2026-01-01T00:00:00Z" };
const hirelala = { ...mockreal, id: "hirelala-id", slug: "hirelala", name: "Hirelala", brand_name: "Hirelala", description: "Find your next opportunity" };
const admin = { id: "admin-id", name: "Gary", email: "gary@example.com", role: "admin", is_active: true, must_change_password: false, last_login_at: null, created_at: "2026-01-01T00:00:00Z" };
const person = { ...admin, id: "person-id", name: "Alex", email: "alex@example.com", role: "member" };
const member = (role: string) => ({ user_id: person.id, name: person.name, email: person.email, role, user_role: "member", effective_role: role, is_active: true, added_at: admin.created_at });

async function mockApp(page: Page, options: { empty?: boolean; viewer?: boolean; owner?: boolean; role?: "owner" | "editor" | "viewer"; active?: number } = {}) {
  let brands = options.empty ? [] : [{ ...mockreal, logo_version: null as string | null }, { ...hirelala, logo_version: null as string | null }];
  let logoVersion = 0;
  let displayName = "Test account";
  const users = [admin, person];
  const members: Record<string, ReturnType<typeof member>[]> = {
    [mockreal.id]: [member(options.role ?? (options.viewer ? "viewer" : "owner"))], [hirelala.id]: [member("viewer")],
  };
  const requests: { path: string; method: string; body: any }[] = [];
  await page.addInitScript(({ user, rememberedId }) => {
    if (localStorage.getItem("growos-app")) return;
    localStorage.setItem("growos-app", JSON.stringify({ state: { token: "test-token", user, brandId: rememberedId, theme: "light" }, version: 0 }));
  }, { user: options.viewer || options.owner || options.role ? person : admin, rememberedId: mockreal.id });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api/, "");
    const method = request.method();
    const body = request.headers()["content-type"]?.includes("multipart/form-data") ? null : request.postDataJSON();
    requests.push({ path, method, body });
    let data: any = [];
    if (path === "/meta") data = { auth_required: true };
    else if (path === "/auth/logout") { await route.fulfill({ status: 204 }); return; }
    else if (path.endsWith("/chat/conversations") && method === "POST") data = { id: "conversation-1", title: "New chat", updated_at: admin.created_at };
    else if (path === "/auth/login") data = { token: "viewer-token", user: person };
    else if (path === "/account") {
      if (method === "PATCH") displayName = body.display_name;
      data = { display_name: displayName };
    }
    else if (path === "/auth/me") data = options.viewer || options.owner || options.role ? person : admin;
    else if (path === "/brands") {
      if (method === "POST") {
        const created = { ...mockreal, ...body, logo_version: null, id: "new-id", slug: "new-brand" };
        brands = [...brands, created];
        data = created;
      } else data = request.headers()["x-auth-token"] === "viewer-token" ? brands.filter((p) => p.id === hirelala.id) : brands;
    } else if (path.endsWith("/logo")) {
      const brand = brands.find((p) => path.includes(p.id))!;
      if (method === "GET") {
        await route.fulfill({ contentType: "image/png", body: PNG }); return;
      }
      brand.logo_version = method === "DELETE" ? null : String(++logoVersion);
      data = brand;
    } else if (path === "/users") {
      if (method === "POST") {
        const created = { ...person, ...body, id: "new-user" };
        users.push(created);
        for (const assignment of body.brand_assignments) members[assignment.brand_id].push({ ...member(assignment.role), user_id: created.id, name: created.name, email: created.email });
        data = created;
      } else data = users;
    } else if (/\/members\//.test(path)) {
      const [, , pid, , uid] = path.split("/");
      members[pid] = members[pid].filter((m) => m.user_id !== uid);
      if (method === "PUT") { data = member(body.role); members[pid].push(data); }
      else { await route.fulfill({ status: 204 }); return; }
    } else if (path.endsWith("/members")) data = members[path.split("/")[2]] ?? [];
    else if (path === "/integrations/providers") data = { categories: {}, providers: [], planned: [] };
    else if (path === "/integrations/property-bindings") data = { domains: [], providers: {} };
    else if (path === "/notifications") data = { unread: 0, items: [] };
    else if (path.endsWith("/overview")) data = { brand: brands.find((p) => path.includes(p.id)), seo: [], geo: { current: null, previous: null, runs_history: [] }, brand_monitoring: { total: 0, mentions: {}, with_intent: 0 }, opportunities: { counts: {}, top: [] }, actions: { counts: {}, recent: [], outcomes: [] } };
    else if (path.endsWith("/jobs/activity")) data = { active: options.active ?? 0 };
    else if (options.role && path.endsWith("/domains")) data = [{ id: "website-id", brand_id: mockreal.id, hostname: "mockreal.com", base_url: "https://mockreal.com", role: "primary", watch_urls: [] }];
    else if (path.endsWith("/plan")) data = { summary: {}, setup: [], business: [], strategy: [], fix: [], routine: [], manual: [], members: [] };
    else if (path.endsWith("/actions/linked")) data = {};
    else if (path.endsWith("/scorecard")) data = null;
    else if (/^\/brands\/[^/]+$/.test(path)) data = brands.find((p) => path.includes(p.id));
    await route.fulfill({ json: data });
  });
  return requests;
}

test("entry pages remain available with no brands", async ({ page }, testInfo) => {
  const requests = await mockApp(page, { empty: true });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Brands", exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("empty.png") });
  await expect(page.getByText("No brands yet")).toBeVisible();
  await expect(page.locator("aside nav").getByRole("link")).toHaveText(["Brands", "Connections", "Providers", "Members", "Account"]);
  await expect(page.getByRole("button", { name: "Add" })).toBeVisible();
  await page.getByRole("link", { name: "Members", exact: true }).click();
  await expect(page.getByRole("heading", { name: /^Team/ })).toBeVisible();
  await page.getByRole("link", { name: "Account", exact: true }).click();
  await expect(page.getByRole("heading", { name: /^Account/, level: 1 })).toBeVisible();
  expect(requests.filter((r) => r.path.startsWith("/brands/"))).toEqual([]);
});

test("old results bookmarks open the same brand’s Growth Plan", async ({ page }) => {
  await mockApp(page);
  for (const route of ["results", "actions"]) {
    await page.goto(`/brand/hirelala/${route}`);
    await expect(page).toHaveURL(/\/brand\/hirelala\/plan\?status=all$/);
    await expect(page.getByRole("heading", { name: "Your growth plan" })).toBeVisible();
    await expect(page.locator("aside").getByRole("link", { name: "Results", exact: true })).toHaveCount(0);
  }
});

test("Only mine combines with task filters and individual fixes export as plan tasks", async ({ page }) => {
  await mockApp(page, { viewer: true });
  const template = {
    category: "website", cadence: "once", status: "todo", developer: true, assignee_id: person.id,
    impact: 50, priority: 50, target_urls: [], target_keywords: [], steps: [], suggestions: {}, evidence: [],
  };
  const titles = { fix: "Repair broken links", business: "Publish a favicon", other: "Contact directory editors", done: "Set canonical URLs" };
  await page.route("**/api/brands/mockreal-id/plan", route => route.fulfill({ json: {
    summary: {}, setup: [], strategy: [], routine: [], manual: [], members: [],
    business: [{ ...template, section: "business", seq: 4, id: "favicon", title: titles.business }],
    fix: [
      { ...template, section: "fix", seq: 1, id: "links", title: titles.fix,
        steps: ["Replace the broken link."], suggestions: { pages: [{ url: "https://mockreal.com/pricing" }],
          verification_urls: ["https://mockreal.com/pricing", "https://mockreal.com/previously-affected"] } },
      { ...template, section: "fix", seq: 2, id: "directory", title: titles.other, developer: false, assignee_id: admin.id },
      { ...template, section: "fix", seq: 3, id: "canonical", title: titles.done, status: "done" },
    ],
  } }));
  const rows = page.getByRole("table").locator("tbody tr");
  await page.goto("/brand/mockreal/plan");
  await expect(rows).toHaveCount(3);
  const mine = page.getByRole("checkbox", { name: "Only mine", exact: true });
  await mine.check();
  await expect(rows).toHaveText([new RegExp(titles.fix), new RegExp(titles.business)]);
  const taskTrigger = page.getByRole("button", { name: "Filter Task", exact: true });
  await expect(taskTrigger).toHaveAttribute("data-active", "false");
  const taskFilter = await openColumnFilter(page, "Task");
  await expect(taskFilter.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Website code fixes", exact: true })).toHaveCount(0);
  const titleSearch = taskFilter.getByPlaceholder("Search tasks…");
  await titleSearch.fill("broken links");
  await titleSearch.press("Enter");
  await expect(rows).toHaveText([new RegExp(titles.fix)]);
  await taskFilter.getByRole("button", { name: "Clear filter", exact: true }).click();
  await taskFilter.getByRole("button", { name: "Close", exact: true }).click();
  await expect(mine).toBeChecked();
  await expect(rows).toHaveText([new RegExp(titles.fix), new RegExp(titles.business)]);
  const openFix = rows.getByRole("button", { name: titles.fix, exact: true });
  await openFix.press("Enter");
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByRole("heading", { name: titles.fix, exact: true })).toBeVisible();
  await expect.poll(() => drawer.evaluate(el => Math.abs(el.getBoundingClientRect().right - window.innerWidth))).toBeLessThan(2);
  await expect(page).toHaveURL(/item=links(?:&|$)/);
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(openFix).toBeFocused();
  await expect(mine).toBeChecked();
  await expect(taskTrigger).toHaveAttribute("data-active", "false");
  await expect(rows).toHaveText([new RegExp(titles.fix), new RegExp(titles.business)]);
  const exportCsv = async (count: number) => {
    await page.getByRole("button", { name: "Export CSV", exact: true }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("dialog", { name: "Export CSV" }).getByRole("button", {
      name: `Export ${count} ${count === 1 ? "row" : "rows"}`, exact: true,
    }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("growth-plan.csv");
    return readFile((await file.path())!, "utf8");
  };
  const filtered = await exportCsv(2);
  expect(filtered).toContain(titles.fix);
  expect(filtered).toContain(titles.business);
  expect(filtered).toContain("https://mockreal.com/pricing");
  expect(filtered).toContain("https://mockreal.com/previously-affected");
  expect(filtered).toContain("Replace the broken link.");
  expect(filtered).not.toContain(titles.other);
  expect(filtered).not.toContain(titles.done);

  await page.getByRole("checkbox", { name: `Select ${titles.business}`, exact: true }).check();
  const selected = await exportCsv(1);
  expect(selected).toContain(titles.business);
  expect(selected).not.toContain(titles.fix);

  await chooseColumnOption(page, "Status", "Completed");
  await expect(rows).toHaveText([new RegExp(titles.done)]);
  await rows.first().click();
  await drawer.getByRole("button", { name: /Expand/ }).click();
  await expect(page).toHaveURL(/\/brand\/mockreal\/plan\/canonical(?:\?|$)/);
  await expect(page.getByRole("heading", { name: titles.done, exact: true })).toBeVisible();
  for (const route of ["/plan/developer-fixes?status=all", "/plan?item=developer-fixes&status=all", "/plan?codeFixes=1&status=all"]) {
    await page.goto(`/brand/mockreal${route}`);
    await expect(page).toHaveURL(/\/brand\/mockreal\/plan\?status=all$/);
    await expect(rows).toHaveCount(4);
    await expect(rows.getByRole("button", { name: titles.other })).toBeVisible();
  }
  await page.goto("/brand/mockreal/plan?codeFixes=1&item=links");
  await expect(page).toHaveURL(/\/brand\/mockreal\/plan\?item=links$/);
  await expect(drawer.getByRole("heading", { name: titles.fix, exact: true })).toBeVisible();
});

test("submission catalogue search and the Place column filter can be combined", async ({ page }) => {
  await mockApp(page, { viewer: true });
  const task = { id: "listings", title: "Claim business listings", section: "business", source: "business:listings",
    category: "website", cadence: "once", status: "todo", steps: [], suggestions: {} };
  await page.route("**/api/brands/mockreal-id/plan", route => route.fulfill({ json: {
    summary: {}, setup: [], business: [task], strategy: [], fix: [], routine: [], manual: [], members: [],
  } }));
  const audienceMatch = { slug: "creator-network", name: "Creator Network", description: "A workspace", audience: "Editors", type: "directory" };
  const descriptionMatch = { slug: "index", name: "Publication Index", description: "Resources for editors", audience: "Writers", type: "directory" };
  await page.route("**/api/brands/mockreal-id/plan/listings*", route => {
    const searching = new URL(route.request().url()).searchParams.get("q") === "editors";
    return route.fulfill({ json: { available: true, filtered: searching, destinations: searching ? [audienceMatch, descriptionMatch] : [descriptionMatch],
      audiences: ["Editors", "Writers"], reddit: { count: 0, subreddits: [] } } });
  });
  await page.goto("/brand/mockreal/plan/listings");
  const rows = page.getByRole("table").locator("tbody tr");
  await expect(rows).toHaveText([/Publication Index/]);
  const search = page.getByPlaceholder("Search places…");
  await search.fill("editors");
  await search.press("Enter");
  await expect(rows).toHaveText([/Creator Network/, /Publication Index/]);
  const panel = await openColumnFilter(page, "Place");
  const place = panel.getByPlaceholder("Filter place…");
  await place.fill("editors");
  await place.press("Enter");
  await expect(rows).toHaveText([/Publication Index/]);
  await panel.getByRole("button", { name: "Clear filter", exact: true }).click();
  await expect(rows).toHaveText([/Creator Network/, /Publication Index/]);
  await expect(search).toHaveValue("editors");
});

async function exportPlanColumns(page: Page, count: number, columns: string[]) {
  await page.getByRole("button", { name: "Export CSV", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Export CSV" });
  await dialog.getByRole("button", { name: "Clear", exact: true }).click();
  for (const name of columns) await dialog.getByRole("checkbox", { name, exact: true }).check();
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: `Export ${count} rows`, exact: true }).click();
  const csv = await readFile((await (await download).path())!, "utf8");
  return csv.trim().split(/\r?\n/);
}

test("plan rows, filters and CSV use one frequency and one category per task", async ({ page }) => {
  await mockApp(page, { viewer: true });
  const cases = [
    // Section, stored topic and cadence, displayed frequency and category.
    ["strategy", "content", "once", "One-time", "Growth initiatives"],
    ["business", "website", "once", "One-time", "Business basics"],
    ["setup", "brand", "once", "One-time", "Start here"],
    ["routine", "content", "daily", "Every day", "Content"],
    ["routine", "website", "weekly", "Every week", "Website"],
    ["routine", "brand", "monthly", "Every month", "Brand"],
    ["fix", "website", "once", "One-time", "Website"],
    ["manual", "video", "once", "One-time", "Video"],
  ];
  const tasks = cases.map(([section, category, cadence], index) => ({
    section, category, cadence, seq: index + 1, id: String(index + 1), title: `Task ${index + 1}`,
    status: "todo", impact: 50, priority: 50, steps: [], suggestions: {}, target_urls: [], target_keywords: [],
  }));
  const sections = Object.fromEntries([...new Set(tasks.map(task => task.section))].map(section =>
    [section, tasks.filter(task => task.section === section)]));
  await page.route("**/api/brands/mockreal-id/plan", route => route.fulfill({
    json: { ...sections, summary: {}, members: [] },
  }));
  await page.goto("/brand/mockreal/plan");
  const table = page.getByRole("table");
  const rows = table.locator("tbody tr");
  await expect(rows).toHaveCount(tasks.length);
  const headers = (await table.getByRole("columnheader").allTextContents()).map(header => header.trim());
  for (const name of ["Frequency", "Category"]) expect(headers.filter(header => header === name)).toHaveLength(1);
  for (const [i, task] of tasks.entries()) {
    const cells = rows.filter({ has: page.getByRole("button", { name: task.title, exact: true }) }).getByRole("cell");
    await expect(cells.nth(headers.indexOf("Frequency"))).toHaveText(cases[i][3]);
    await expect(cells.nth(headers.indexOf("Category"))).toHaveText(cases[i][4]);
  }

  expect(await exportPlanColumns(page, tasks.length, ["Title", "Frequency", "Category"])).toEqual([
    '"Title","Frequency","Category"',
    ...tasks.map((task, i) => `"${task.title}","${cases[i][3]}","${cases[i][4]}"`),
  ]);

  const sortButtons = table.getByRole("columnheader").getByRole("button", { name: /^Sort by / });
  await expect(sortButtons).toHaveCount(2);
  await expect(sortButtons.nth(0)).toHaveAccessibleName("Sort by ID");
  await expect(sortButtons.nth(1)).toHaveAccessibleName("Sort by Impact");
  const id = table.getByRole("columnheader", { name: /^ID/ });
  await expect(id.getByRole("button").first()).toHaveAccessibleName("Filter ID");
  for (const column of ["Frequency", "Category", "Status", "Result mode"]) {
    const filter = await openColumnFilter(page, column);
    await expect(filter.getByRole("option", { name: "All", exact: true })).toHaveCount(1);
    await expect(filter.getByRole("option", { name: /^All\s/i })).toHaveCount(0);
    await page.keyboard.press("Escape");
  }
  await expect(table.getByRole("columnheader", { name: /^Result mode/ })).toHaveCSS("white-space", "nowrap");
  await chooseColumnOption(page, "Frequency", "One-time");
  await expect(id).toHaveAttribute("aria-sort", "ascending");
  await expect(rows).toHaveCount(5);
  for (const [i, label] of ["Growth initiatives", "Business basics", "Start here"].entries()) {
    await chooseColumnOption(page, "Category", label);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(tasks[i].title);
  }
  await chooseColumnOption(page, "Category", "Website");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(tasks[6].title);
  await chooseColumnOption(page, "Frequency", "Every week");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(tasks[4].title);
  await id.getByRole("button", { name: "Sort by ID" }).click();
  await expect(id).toHaveAttribute("aria-sort", "descending");
  await chooseColumnOption(page, "Frequency", "Every day");
  await expect(table).toContainText("No tasks match these filters.");
  const panel = await openColumnFilter(page, "Category");
  await panel.getByRole("button", { name: "Clear filter" }).click();
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(tasks[3].title);
});

test("each plan status cell has one badge and CSV uses its displayed status", async ({ page }) => {
  await mockApp(page, { viewer: true });
  const checkedAt = "2026-01-12T12:00:00Z";
  const proof = { at: checkedAt, event: "auto_resolved", verified: true, source: "Website audit", evidence: "Both pages have titles." };
  const cases = [
    { title: "Fix missing titles", status: "done", label: "Verified", resolved_at: checkedAt, history: [proof], developer: true },
    { title: "Review an agreement", status: "done", label: "Done", section: "manual", note: "Agreement signed." },
    { title: "Publish a landing page", status: "done", label: "Done", resolved_at: "2026-01-20T12:00:00Z", history: [proof] },
    { title: "Check listings", status: "todo", label: "To do", section: "routine", cadence: "weekly",
      completions: [{ at: checkedAt }], assignee: { name: "Alex", email: "alex@example.com" } },
    { title: "Draft product copy", status: "in_progress", label: "In progress", origin: "ai" },
    { title: "Archive a campaign", status: "skipped", label: "Skipped" },
  ];
  const tasks = cases.map(({ label, ...task }, index) => ({
    section: "fix", category: "website", cadence: "once", target_urls: [], target_keywords: [],
    steps: [], suggestions: {}, evidence: [], impact: 50, priority: 50, ...task,
    id: String(index + 1), key: `test:${index + 1}`, seq: index + 1,
  }));
  const measured = tasks[2];
  const url = "https://mockreal.com/landing";
  await page.route("**/api/brands/mockreal-id/plan", route => route.fulfill({ json: {
    summary: {}, members: [], strategy: [], setup: [], business: [],
    fix: tasks.filter(t => t.section === "fix"), routine: tasks.filter(t => t.section === "routine"), manual: tasks.filter(t => t.section === "manual"),
  } }));
  await page.route("**/api/brands/mockreal-id/actions/linked", route => route.fulfill({ json: {
    [measured.id]: { action_id: "landing-change", status: "done", target_urls: [url], target_keywords: [], target_prompt_ids: [], completed_at: measured.resolved_at },
  } }));
  await page.goto("/brand/mockreal/plan?status=all");
  const table = page.getByRole("table");
  const rows = table.locator("tbody tr");
  await expect(rows).toHaveCount(tasks.length);
  const headers = (await table.getByRole("columnheader").allTextContents()).map(header => header.trim());
  const statusColumn = headers.indexOf("Status");
  expect(statusColumn).toBeGreaterThanOrEqual(0);
  const frequency = rows.first().getByRole("cell").nth(headers.indexOf("Frequency"));
  await expect(frequency.locator(".rounded-md.border")).toHaveText("One-time");
  for (const task of cases) {
    const row = rows.filter({ has: page.getByRole("button", { name: task.title, exact: true }) });
    const cell = row.getByRole("cell").nth(statusColumn);
    await expect(cell).toHaveText(task.label);
    await expect(cell.locator(".rounded-md.border")).toHaveCount(1);
  }
  expect(await exportPlanColumns(page, tasks.length, ["Title", "Status"])).toEqual([
    '"Title","Status"', ...cases.map(task => `"${task.title}","${task.label}"`),
  ]);
  await rows.getByRole("button", { name: cases[0].title }).click();
  const results = page.getByRole("dialog").getByRole("region", { name: "Task results" });
  await expect(results).toContainText(proof.evidence);
  await page.keyboard.press("Escape");
  await rows.getByRole("button", { name: measured.title }).click();
  await results.getByText("Measurement targets", { exact: true }).click();
  await expect(results.getByText(url, { exact: true })).toBeVisible();
});

test("plan items show automatic verification and allow a manual result to be recorded", async ({ page }) => {
  await mockApp(page);
  const base = "**/api/brands/mockreal-id/plan";
  const task = { category: "general", section: "manual", cadence: "once", steps: [], target_urls: [], target_keywords: [],
    impact: 50, priority: 0, suggestions: {}, evidence: [], history: [], status: "todo", note: "" };
  const auto = { ...task, id: "title-fix", key: "fix:title", title: "Add missing page titles", section: "fix",
    result_mode: "auto", verification_source: "Website crawl", auto_measurable: true, target_urls: ["https://mockreal.com/"] };
  const manual = { ...task, id: "partner", key: "manual:partner", title: "Speak to the partner", result_mode: "manual" };
  const schedule = { status: "enabled", task_type: "measure_outcomes", interval_minutes: 1440, next_run_at: "2026-12-10T09:00:00Z" };
  await page.route(base, route => route.fulfill({ json: { summary: {}, setup: [], routine: [], members: [], manual: [manual], fix: [auto],
    result_schedules: { verification: schedule, measurement: schedule } } }));
  await page.route(base + "/items/partner/status", route => {
    Object.assign(manual, route.request().postDataJSON());
    return route.fulfill({ json: manual });
  });
  await page.route(base + "/items/partner/manual-result", route => {
    expect(route.request().method()).toBe("PUT");
    manual.note = route.request().postDataJSON().note;
    return route.fulfill({ json: manual });
  });

  await page.goto("/brand/mockreal/plan");
  await chooseColumnOption(page, "Result mode", "Auto");
  await expect(page.getByRole("button", { name: manual.title })).toHaveCount(0);
  await page.getByRole("button", { name: auto.title }).click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByRole("region", { name: "Task results" })).toContainText("Website crawl");
  await expect(drawer.getByRole("button", { name: "Mark done", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await chooseColumnOption(page, "Result mode", "Manual");
  await page.getByRole("button", { name: manual.title }).click();
  await drawer.getByRole("button", { name: "Mark done", exact: true }).click();
  await drawer.getByRole("button", { name: "Add result" }).click();
  await drawer.getByRole("textbox", { name: "Result note", exact: true }).fill("Partner approved the listing");
  await drawer.getByRole("button", { name: "Save result" }).click();
  await expect(drawer.getByRole("region", { name: "Task results" })).toContainText("Partner approved the listing");
});

test("retired integration URLs show page not found in place", async ({ page }) => {
  await mockApp(page);
  for (const path of ["/integrations/connections", "/integrations/configurations", "/configurations"]) {
    await page.goto(path);
    await expect(page.getByText("Page not found", { exact: true })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(path);
  }
});

test("selecting and switching brands uses the slug and keeps links scoped", async ({ page }, testInfo) => {
  await mockApp(page);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Open MockReal", exact: true })).toBeVisible();
  const domain = page.getByRole("link", { name: "Open MockReal", exact: true }).getByText("mockreal.com", { exact: true });
  await expect(domain).toHaveCSS("opacity", "0");
  await page.getByRole("link", { name: "Open MockReal", exact: true }).hover();
  await expect(domain).toHaveCSS("opacity", "1");
  await expect(page.getByRole("link", { name: "Settings for MockReal" })).toHaveAttribute("href", "/brand/mockreal/settings");
  await page.screenshot({ path: testInfo.outputPath("brands.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: testInfo.outputPath("brands-mobile.png"), animations: "disabled" });
  await page.setViewportSize({ width: 1280, height: 720 });
  await domain.click();
  await expect(page).toHaveURL(/\/brand\/mockreal\/overview$/);
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Members", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Full plan", exact: true })).toHaveAttribute("href", "/brand/mockreal/plan");
  await expect(page.getByRole("link", { name: "Settings", exact: true }).first()).toHaveAttribute("href", "/brand/mockreal/settings");
  await page.getByRole("button", { name: "SEO Performance" }).click();
  await expect(page).toHaveURL(/\/brand\/mockreal\/seo\/audit-and-pages$/);
  // Switching brand is a change of subject, not of task: the same report opens under the new brand.
  await page.getByRole("combobox", { name: "Current brand" }).selectOption(hirelala.id);
  await expect(page).toHaveURL(/\/brand\/hirelala\/seo\/audit-and-pages$/);
  await page.getByRole("link", { name: "Back to brands" }).first().click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("link", { name: "Open Hirelala" })).toBeVisible();
});

test("direct links and reload select the URL brand over remembered selection", async ({ page }) => {
  const requests = await mockApp(page);
  await page.goto("/brand/hirelala/overview");
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Current brand" })).toHaveValue(hirelala.id);
  expect(requests.some((r) => r.path.startsWith(`/brands/${mockreal.id}/`))).toBe(false);
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Current brand" })).toHaveValue(hirelala.id);
  await page.getByRole("link", { name: "Back to brands" }).first().click();
  await page.goBack();
  await expect(page).toHaveURL(/\/brand\/hirelala\/overview$/);
});

test("unprefixed brand pages stay at their original URL and show a missing page", async ({ page }) => {
  await mockApp(page);
  await page.goto("/mockreal/plan");
  await expect(page.getByText("Page not found")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/mockreal/plan");
});

test("unknown brands never open a different brand", async ({ page }) => {
  const requests = await mockApp(page);
  await page.goto("/brand/missing/overview");
  await expect(page.getByText("Brand not found")).toBeVisible();
  expect(requests.some((r) => r.path.endsWith("/overview"))).toBe(false);
  await page.getByRole("link", { name: "Back to brands" }).click();
  await expect(page.getByRole("heading", { name: "Brands", exact: true })).toBeVisible();
});

test("creating a brand opens its overview", async ({ page }) => {
  await mockApp(page, { empty: true });
  await page.goto("/");
  await page.getByRole("button", { name: "Add" }).click();
  await page.getByPlaceholder("Acme Inc", { exact: true }).fill("New Brand");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page).toHaveURL(/\/brand\/new-brand\/overview$/);
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
});

test("Team assigns and removes roles independently per brand", async ({ page }, testInfo) => {
  const requests = await mockApp(page);
  await page.goto("/team");
  const row = page.getByRole("row").filter({ hasText: "alex@example.com" });
  await expect(row).toContainText("MockReal");
  await expect(row).toContainText("Admin");
  await expect(row).toContainText("Hirelala");
  await expect(row).toContainText("Viewer");
  await page.screenshot({ path: testInfo.outputPath("team.png") });
  await row.getByRole("button", { name: "Manage access" }).click();
  await page.getByRole("radiogroup", { name: "MockReal role" }).getByRole("radio", { name: "Editor", exact: true }).click();
  await expect(page.getByRole("radiogroup", { name: "MockReal role" }).getByRole("radio", { name: "Editor", exact: true })).toBeChecked();
  await expect(page.getByRole("radiogroup", { name: "Hirelala role" }).getByRole("radio", { name: "Viewer", exact: true })).toBeChecked();
  await page.getByRole("radiogroup", { name: "Hirelala role" }).getByRole("radio", { name: "No access", exact: true }).click();
  await expect(page.getByRole("radiogroup", { name: "Hirelala role" }).getByRole("radio", { name: "No access", exact: true })).toBeChecked();
  await page.screenshot({ path: testInfo.outputPath("brand-access-radios.png") });
  expect(requests.filter((r) => r.method === "PUT" || r.method === "DELETE")).toEqual([]);
  const backgroundRow = page.getByRole("row", { includeHidden: true }).filter({ hasText: "alex@example.com" });
  await expect(backgroundRow).toContainText("Admin");
  await expect(backgroundRow).toContainText("Viewer");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(row).toContainText("Editor");
  await expect(row).not.toContainText("Hirelala");
  expect(requests.find((r) => r.method === "PUT")?.path).toBe(`/brands/${mockreal.id}/members/${person.id}/role`);
  expect(requests.find((r) => r.method === "DELETE")?.path).toBe(`/brands/${hirelala.id}/members/${person.id}`);
});

test("closing brand access discards unsaved role selections", async ({ page }) => {
  const requests = await mockApp(page);
  await page.goto("/team");
  const manage = page.getByRole("row").filter({ hasText: "alex@example.com" }).getByRole("button", { name: "Manage access" });
  const mockrealRole = page.getByRole("radiogroup", { name: "MockReal role" });
  await manage.click();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await mockrealRole.getByRole("radio", { name: "Editor", exact: true }).check();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await manage.click();
  await expect(mockrealRole.getByRole("radio", { name: "Admin", exact: true })).toBeChecked();
  await mockrealRole.getByRole("radio", { name: "Viewer", exact: true }).check();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await manage.click();
  await expect(mockrealRole.getByRole("radio", { name: "Admin", exact: true })).toBeChecked();
  expect(requests.filter((r) => r.method === "PUT" || r.method === "DELETE")).toEqual([]);
});

test("failed brand access saves keep drafts and retry only unsaved changes", async ({ page }) => {
  const requests = await mockApp(page);
  let failed = false;
  await page.route(`**/api/brands/${hirelala.id}/members/${person.id}/role`, async (route) => {
    if (!failed) {
      failed = true;
      await route.fulfill({ status: 503, json: { detail: "Please retry" } });
    } else await route.fallback();
  });
  await page.goto("/team");
  await page.getByRole("row").filter({ hasText: "alex@example.com" }).getByRole("button", { name: "Manage access" }).click();
  await page.getByRole("radiogroup", { name: "MockReal role" }).getByRole("radio", { name: "Editor", exact: true }).check();
  await page.getByRole("radiogroup", { name: "Hirelala role" }).getByRole("radio", { name: "Admin", exact: true }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/Could not save Hirelala: Please retry/)).toBeVisible();
  await expect(page.getByText(/Earlier changes were saved/)).toBeVisible();
  await expect(page.getByRole("radiogroup", { name: "Hirelala role" }).getByRole("radio", { name: "Admin", exact: true })).toBeChecked();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(requests.filter((r) => r.method === "PUT" && r.path.includes(mockreal.id))).toHaveLength(1);
  expect(requests.filter((r) => r.method === "PUT" && r.path.includes(hirelala.id))).toHaveLength(1);
});

test("new people receive independent brand assignments without account admin rights", async ({ page }, testInfo) => {
  const requests = await mockApp(page);
  await page.goto("/team");
  await page.getByRole("button", { name: "Add" }).click();
  await page.getByRole("textbox", { name: "Email", exact: true }).fill("new@example.com");
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("New Person");
  await page.getByLabel("Temporary password", { exact: true }).fill("temporary-password");
  await page.getByRole("radiogroup", { name: "MockReal role" }).getByRole("radio", { name: "Admin", exact: true }).check();
  await page.getByRole("radiogroup", { name: "Hirelala role" }).getByRole("radio", { name: "Viewer", exact: true }).check();
  await page.screenshot({ path: testInfo.outputPath("add-person-radios.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("radiogroup", { name: "MockReal role" }).getByRole("radio", { name: "Admin", exact: true })).toBeChecked();
  expect(await page.getByRole("dialog").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("add-person-radios-mobile.png") });
  await page.getByRole("dialog").getByRole("button", { name: "Add" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const created = requests.find((r) => r.path === "/users" && r.method === "POST")!.body;
  expect(created.role).toBe("member");
  expect(created.brand_assignments).toEqual([{ brand_id: mockreal.id, role: "owner" }, { brand_id: hirelala.id, role: "viewer" }]);
  await expect(page.getByRole("row").filter({ hasText: "new@example.com" })).toContainText("Admin");
});

test("viewers can view Team without account-management controls", async ({ page }) => {
  const requests = await mockApp(page, { viewer: true });
  await page.goto("/team");
  await expect(page.getByRole("row").filter({ hasText: "alex@example.com" })).toContainText("Viewer");
  await expect(page.getByRole("button", { name: "Add" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Manage access" })).toHaveCount(0);
  expect(requests.some((r) => r.path === "/users")).toBe(false);
});

test("table header filters fit a narrow workspace across pages and restore keyboard focus", async ({ page }) => {
  await mockApp(page);
  const base = "**/api/brands/mockreal-id";
  await page.route(base + "/domains", route => route.fulfill({ json: [{ id: "site", role: "primary", hostname: "example.com", watch_urls: [] }] }));
  await page.route(base + "/seo/domains/site/performance", route => route.fulfill({ json: [{ id: "measurement", url: "https://example.com", scores: {}, metrics: {}, audits: [] }] }));
  await page.route(base + "/competitors", route => route.fulfill({ json: [{ id: "competitor", name: "Example", aliases: [] }] }));
  await page.route(base + "/geo/visibility", route => route.fulfill({ json: { summary: { competitors: {} } } }));
  await page.route(base + "/geo/observations?**", route => route.fulfill({ json: [{ id: "answer", provider_key: "example", observed_at: admin.created_at, mentions: [], citations: [] }] }));
  await page.route(base + "/plan", route => route.fulfill({ json: { summary: {}, setup: [{ id: "task", title: "Review website", section: "setup", category: "business", impact: 1, status: "todo" }], fix: [], routine: [], members: [] } }));
  await page.setViewportSize({ width: 320, height: 800 });
  for (const path of ["/team", "/brand/mockreal/results", "/brand/mockreal/geo/answers", "/brand/mockreal/competitors", "/brand/mockreal/seo/page-performance", "/brand/mockreal/plan"]) {
    await test.step(path, async () => {
      await page.goto(path);
      const trigger = page.getByRole("columnheader").getByRole("button", { name: /^Filter / }).first();
      await expect(trigger).toBeVisible();
      await expect(page.getByRole("columnheader").getByRole("textbox")).toHaveCount(0);
      await expect(page.getByRole("dialog", { name: /^Filter / })).toHaveCount(0);
      await trigger.click();
      const panel = page.getByRole("dialog", { name: /^Filter / });
      await expect(panel).toBeVisible();
      await expect.poll(() => panel.evaluate(el => {
        const bounds = el.getBoundingClientRect();
        return bounds.width > 0 && bounds.left >= 0 && bounds.right <= window.innerWidth && el.scrollWidth <= el.clientWidth;
      })).toBe(true);
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
    });
  }
});

async function dragPanelEdge(page: Page, name: string, deltaX: number) {
  const handle = page.getByRole("separator", { name, exact: true });
  await handle.hover();
  const bounds = await handle.boundingBox();
  if (!bounds) throw new Error(`Missing resize handle: ${name}`);
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + deltaX, y, { steps: 5 });
  await page.mouse.up();
}

function panelWidth(panel: Locator) {
  return panel.evaluate(el => Math.round(el.getBoundingClientRect().width));
}

test("menu and chat widths can be dragged independently and survive a reload", async ({ page }) => {
  await mockApp(page);
  await page.setViewportSize({ width: 1440, height: 880 });
  await page.goto("/brand/mockreal/overview");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const menu = page.locator("aside");
  const chat = page.getByRole("region", { name: "Brand chat" });
  const menuWidth = await panelWidth(menu);
  const chatWidth = await panelWidth(chat);

  await dragPanelEdge(page, "Resize menu", 60);
  await expect.poll(() => panelWidth(menu)).toBe(menuWidth + 60);
  await dragPanelEdge(page, "Resize chat", -90);
  await expect.poll(() => panelWidth(chat)).toBe(chatWidth + 90);
  await dragPanelEdge(page, "Resize chat", 30);
  await expect.poll(() => panelWidth(chat)).toBe(chatWidth + 60);
  await page.reload();
  await expect.poll(() => panelWidth(menu)).toBe(menuWidth + 60);
  await expect.poll(() => panelWidth(chat)).toBe(chatWidth + 60);

  await page.setViewportSize({ width: 1024, height: 800 });
  await expect.poll(() => panelWidth(page.getByRole("main"))).toBeGreaterThanOrEqual(320);
  await page.setViewportSize({ width: 390, height: 844 });
  const overlay = page.getByRole("dialog", { name: "Brand chat" });
  await expect(overlay).toBeVisible();
  expect(await panelWidth(overlay)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1440, height: 880 });
  await expect.poll(() => panelWidth(chat)).toBe(chatWidth + 60);
  await expect.poll(() => panelWidth(menu)).toBe(menuWidth + 60);
});

test("detail drawers remember dragged widths after reopening and across viewport changes", async ({ page }) => {
  await mockApp(page, { viewer: true });
  await page.route("**/api/brands/mockreal-id/plan", route => route.fulfill({ json: {
    summary: {}, setup: [], business: [], strategy: [], routine: [], manual: [], members: [],
    fix: [{ id: "links", seq: 1, title: "Repair links", section: "fix", category: "website", cadence: "once",
      status: "todo", steps: [], target_urls: [], target_keywords: [], evidence: [], suggestions: {} }],
  } }));
  await page.setViewportSize({ width: 1360, height: 800 });
  await page.goto("/brand/mockreal/plan?item=links");
  const drawer = page.getByRole("dialog", { name: "Repair links" });
  const initial = await panelWidth(drawer);
  await dragPanelEdge(page, "Resize drawer", -80);
  await expect.poll(() => panelWidth(drawer)).toBe(initial + 80);
  await drawer.getByRole("button", { name: "Close", exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await page.getByRole("button", { name: "Repair links", exact: true }).click();
  await expect.poll(() => panelWidth(drawer)).toBe(initial + 80);
  await page.reload();
  await expect.poll(() => panelWidth(drawer)).toBe(initial + 80);
  await page.setViewportSize({ width: 390, height: 800 });
  await expect.poll(() => panelWidth(drawer)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1360, height: 800 });
  await expect.poll(() => panelWidth(drawer)).toBe(initial + 80);
  const handle = drawer.getByRole("separator", { name: "Resize drawer" });
  await handle.press("ArrowRight");
  await expect.poll(() => panelWidth(drawer)).toBeLessThan(initial + 80);
  await handle.press("ArrowLeft");
  await expect.poll(() => panelWidth(drawer)).toBe(initial + 80);
});

test("overview fits the available workspace on phones and beside an open chat", async ({ page }) => {
  await mockApp(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/brand/mockreal/overview");
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
  const main = page.getByRole("main");
  const fits = () => main.evaluate(el => el.scrollWidth <= el.clientWidth);
  await expect.poll(fits).toBe(true);
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByRole("region", { name: "Brand chat" })).toBeVisible();
  await expect.poll(fits).toBe(true);
});

test("mobile logo button returns to entry navigation", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApp(page);
  await page.goto("/brand/mockreal/overview");
  await page.locator("header").getByRole("link", { name: "Back to brands" }).click();
  await expect(page.getByRole("heading", { name: "Brands", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByRole("link", { name: "Members", exact: true }).click();
  await expect(page.getByRole("heading", { name: /^Team/ })).toBeVisible();
  await expect.poll(() => page.locator("aside").evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("mobile.png") });
});

test("switching accounts clears the brand and team visibility from the previous session", async ({ page }) => {
  await mockApp(page);
  await page.goto("/team");
  await expect(page.getByRole("row").filter({ hasText: "gary@example.com" })).toBeVisible();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.locator('input[type="email"]').fill(person.email);
  await page.locator('input[autocomplete="current-password"]').fill("test-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("row").filter({ hasText: "alex@example.com" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "gary@example.com" })).toHaveCount(0);
  await page.getByRole("link", { name: "Brands", exact: true }).click();
  await expect(page.getByRole("link", { name: "Open Hirelala", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open MockReal", exact: true })).toHaveCount(0);
});

test("brand logos can be uploaded, replaced, displayed in the list and removed", async ({ page }) => {
  await mockApp(page);
  await page.goto("/brand/mockreal/settings");
  await page.getByLabel("Brand logo", { exact: true }).setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: PNG });
  await expect(page.getByRole("img", { name: "MockReal logo", exact: true })).toBeVisible();
  await expect(page.locator("main").getByRole("status")).toHaveText("Logo saved");
  await page.getByLabel("Brand logo", { exact: true }).setInputFiles({ name: "replacement.png", mimeType: "image/png", buffer: PNG });
  await expect(page.locator("main").getByRole("status")).toHaveText("Logo saved");
  await page.getByRole("link", { name: "Back to brands" }).first().click();
  const card = page.getByRole("link", { name: "Open MockReal", exact: true });
  await expect(card.getByRole("img", { name: "MockReal logo" })).toBeVisible();
  await expect(page.getByText("View overview", { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(card.getByRole("img", { name: "MockReal logo" })).toBeVisible();
  await card.click();
  await expect(page).toHaveURL(/\/brand\/mockreal\/overview$/);
  await page.getByRole("link", { name: "Settings", exact: true }).first().click();
  await page.getByRole("button", { name: "Remove logo", exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove logo", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Back to brands" }).first().click();
  await expect(card.getByRole("img", { name: "MockReal logo", exact: true })).toHaveCount(0);
});

test("creating a brand can include a logo", async ({ page }) => {
  const requests = await mockApp(page, { empty: true });
  await page.goto("/setup");
  await page.getByPlaceholder("Acme Inc", { exact: true }).fill("New Brand");
  await page.getByLabel("Brand logo", { exact: true }).setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: PNG });
  await expect(page.getByRole("img", { name: "Logo preview" })).toBeVisible();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page).toHaveURL(/\/brand\/new-brand\/overview$/);
  await page.getByRole("link", { name: "Back to brands" }).first().click();
  await expect(page.getByRole("link", { name: "Open New Brand" }).getByRole("img", { name: "New Brand logo" })).toBeVisible();
  expect(requests.filter((r) => r.path === "/brands" && r.method === "POST")).toHaveLength(1);
});

test("invalid logo selection shows an error without sending an upload", async ({ page }) => {
  const requests = await mockApp(page);
  await page.goto("/brand/mockreal/settings");
  await page.getByLabel("Brand logo", { exact: true }).setInputFiles({ name: "logo.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg/>") });
  await expect(page.getByText("Choose a valid image.", { exact: false })).toBeVisible();
  expect(requests.some((r) => r.path.endsWith("/logo") && r.method === "PUT")).toBe(false);
});

test("retrying a failed logo upload during setup does not duplicate the brand", async ({ page }) => {
  const requests = await mockApp(page, { empty: true });
  let fail = true;
  await page.route("**/api/brands/new-id/logo", async (route) => {
    if (fail && route.request().method() === "PUT") {
      fail = false;
      await route.fulfill({ status: 400, json: { detail: "Choose a valid PNG, JPG or WebP image." } });
    } else await route.fallback();
  });
  await page.goto("/setup");
  await page.getByPlaceholder("Acme Inc", { exact: true }).fill("New Brand");
  await page.getByLabel("Brand logo", { exact: true }).setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: PNG });
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByText("Your brand is saved.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Finish setup", exact: true }).click();
  await expect(page).toHaveURL(/\/brand\/new-brand\/overview$/);
  expect(requests.filter((r) => r.path === "/brands" && r.method === "POST")).toHaveLength(1);
});

test("viewers cannot upload or remove a brand logo", async ({ page }) => {
  await mockApp(page, { viewer: true });
  await page.goto("/brand/mockreal/settings");
  await expect(page).toHaveURL(/\/brand\/mockreal\/overview$/);
  await expect(page.getByLabel("Brand logo", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Remove logo", exact: true })).toHaveCount(0);
});

for (const role of ["viewer", "editor", "owner"] as const) {
  test(`${role} sees the brand navigation and actions allowed by their role`, async ({ page }) => {
    const requests = await mockApp(page, { role });
    await page.goto("/brand/mockreal/overview");
    const sidebar = page.locator("aside");
    await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
    // Wait for membership to resolve before checking absent controls.
    await expect.poll(() => requests.some((r) => r.path === `/brands/${mockreal.id}/members`)).toBe(true);
    if (role !== "viewer") await expect(sidebar.getByRole("button", { name: "Run", exact: true })).toBeVisible();
    else await expect(sidebar.getByRole("button", { name: "Run", exact: true })).toHaveCount(0);
    for (const name of ["Jobs", "Settings"]) {
      await expect(sidebar.getByRole("link", { name, exact: true })).toHaveCount(role === "owner" ? 1 : 0);
    }
    // Provider keys are the account's: the brand menu never offers Integrations, whatever the brand role.
    await expect(sidebar.getByRole("link", { name: /^(Connections|Providers)$/ })).toHaveCount(0);
    for (const [route, heading, button] of [
      ["geo/prompts", "Prompts", "Add"],
      ["competitors", "Competitors", "Add"],
      ["competitors/watched-pages", "Watched pages", "Add"],
      ["seo/keywords", "Keywords", "Add"],
      ["plan", "Your growth plan", "Add task"],
    ]) {
      await page.goto(`/brand/mockreal/${route}`);
      await expect(page.getByRole("heading", { name: new RegExp(`^${heading}`), level: 1 })).toBeVisible();
      const add = page.locator("main").getByRole("button", { name: button, exact: true });
      if (role === "viewer") await expect(add).toHaveCount(0);
      else await expect(add.first()).toBeVisible();
      await expect(page.getByRole("button", { name: /^Suggest prompts$|^Suggest competitors$|^Re-run$/ })).toHaveCount(0);
    }
    await page.goto("/brand/mockreal/competitors/keyword-gap");
    await expect(page.getByRole("heading", { name: /^Keyword gap/, level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "Re-run", exact: true })).toHaveCount(0);
    expect(requests.filter((r) => r.method !== "GET")).toEqual([]);
  });
}

for (const role of ["viewer", "editor"] as const) {
  test(`${role} cannot open admin pages by URL`, async ({ page }) => {
    const requests = await mockApp(page, { role });
    for (const section of ["jobs", "settings"]) {
      await page.goto(`/brand/mockreal/${section}`);
      await expect(page).toHaveURL(/\/brand\/mockreal\/overview$/);
      await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
    }
    // Integrations is an account page for administrators; a brand member is sent back to the brand list.
    for (const url of ["/connections", "/providers"]) {
      await page.goto(url);
      await expect(page).toHaveURL(/\/$/);
    }
    expect(requests.some((r) => r.path.startsWith("/integrations/") || r.path.endsWith("/schedules"))).toBe(false);
  });
}

test("brand switching recalculates permissions and hides Run for a viewer", async ({ page }) => {
  await mockApp(page, { role: "owner" });
  await page.goto("/brand/mockreal/settings");
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: "Current brand" }).selectOption(hirelala.id);
  await expect(page).toHaveURL(/\/brand\/hirelala\/overview$/);
  await expect(page.getByRole("button", { name: "Run", exact: true })).toHaveCount(0);
  await expect(page.locator("aside").getByRole("link", { name: "Settings", exact: true })).toHaveCount(0);
});

test("The up arrow follows the logo and the Run icon sits at the right of Jobs on desktop and mobile", async ({ page }, testInfo) => {
  await mockApp(page, { role: "editor" });
  await page.goto("/brand/mockreal/overview");
  for (const mobile of [false, true]) {
    if (mobile) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "Open menu" }).click();
    }
    const sidebar = page.locator("aside");
    const home = sidebar.getByRole("link", { name: "Back to brands", exact: true });
    const logo = sidebar.getByRole("link", { name: "GrowOS", exact: true });
    const run = sidebar.getByRole("button", { name: "Run", exact: true });
    const status = sidebar.getByRole("status", { name: "Worker status" });
    await expect(status).toHaveCount(0);
    await expect(run).toHaveText("");
    await expect(run.locator("svg")).toHaveCount(1);
    await expect(home).toHaveAttribute("href", "/");
    await expect(logo).toHaveAttribute("href", "/");
    await expect.poll(() => sidebar.evaluate(el => el.getBoundingClientRect().left)).toBe(0);
    const [h, l, r] = await Promise.all([home, logo, run].map((el) => el.boundingBox()));
    const leftHome = sidebar.getByRole("link", { name: "Home", exact: true });
    await expect(leftHome).toHaveAttribute("href", "/");
    const left = (await leftHome.boundingBox())!;
    expect(left.x + left.width).toBeLessThanOrEqual(l!.x);
    expect(l!.x + l!.width).toBeLessThanOrEqual(h!.x);
    await expect(home.locator("svg.lucide-arrow-up")).toBeVisible();
    const jobs = (await sidebar.getByText("Jobs", { exact: true }).boundingBox())!;
    const nav = (await sidebar.getByRole("navigation").boundingBox())!;
    expect(jobs.x + jobs.width).toBeLessThanOrEqual(r!.x);
    expect(Math.abs(jobs.y + jobs.height / 2 - (r!.y + r!.height / 2))).toBeLessThan(2);
    expect(nav.x + nav.width - (r!.x + r!.width)).toBeLessThanOrEqual(16);
    await page.screenshot({ path: testInfo.outputPath(mobile ? "sidebar-mobile.png" : "sidebar-desktop.png"), animations: "disabled" });
    await run.click();
    const picker = page.getByRole("dialog", { name: "Run jobs" });
    await expect(picker).toBeVisible();
    await expect(page).toHaveURL(/\/overview$/);
    await picker.getByRole("button", { name: "Cancel" }).click();
  }
});

test("Run button shows the active count", async ({ page }) => {
  await mockApp(page, { role: "editor", active: 27 });
  await page.goto("/brand/mockreal/overview");
  await expect(page.getByRole("button", { name: "Running (27)", exact: true })).toBeVisible();
});

test("batch brand deletion retries only failed selections", async ({ page }) => {
  await mockApp(page);
  const deleted: string[] = [];
  await page.route("**/api/brands/*-id", async route => {
    if (route.request().method() !== "DELETE") return route.fallback();
    const id = route.request().url().split("/").pop()!;
    deleted.push(id);
    if (id === hirelala.id && deleted.length === 2) {
      await route.fulfill({ status: 503, json: { detail: "Try again" } });
    } else await route.fulfill({ status: 204 });
  });
  await page.goto("/");
  await page.getByRole("checkbox", { name: "Select all matching rows" }).check();
  page.on("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Delete brands and their data" }).click();
  await expect(page.getByRole("alert")).toContainText("1 failed");
  await page.getByRole("button", { name: "Delete brands and their data" }).click();
  await expect(page.getByRole("button", { name: "Delete brands and their data" })).toHaveCount(0);
  expect(deleted).toEqual([mockreal.id, hirelala.id, hirelala.id]);
});

test("team batch selection excludes the current account from deletion and exports a subset", async ({ page }) => {
  await mockApp(page);
  await page.goto("/team");
  const header = page.getByRole("columnheader").getByRole("checkbox", { name: "Select all matching rows" });
  await page.getByRole("button", { name: "Export CSV" }).click();
  await expect(page.getByRole("button", { name: "Export 2 rows" })).toBeVisible();
  await page.keyboard.press("Escape");
  await header.check();
  await page.getByLabel("Batch action", { exact: true }).selectOption("Delete");
  await expect(page.getByRole("button", { name: "Delete", exact: true }).first()).toBeDisabled();
  await page.getByRole("row").getByRole("checkbox", { name: "Select gary@example.com" }).uncheck();
  await expect(header).toHaveJSProperty("indeterminate", true);
  await expect(page.getByRole("checkbox", { name: "Select alex@example.com" })).toBeChecked();
  await page.getByRole("button", { name: "Export CSV" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("dialog", { name: "Export CSV" }).getByRole("button", { name: "Export 1 row" }).click();
  const csv = await readFile((await (await download).path())!, "utf8");
  expect(csv).toContain(person.email);
  expect(csv).not.toContain(admin.email);
});

test("header selects matching accounts across pages and filters drop hidden selections", async ({ page }) => {
  await mockApp(page);
  const accounts = Array.from({ length: 30 }, (_, i) => ({
    ...person, id: `person-${i}`, name: `Member ${i}`, email: `member-${i}@example.com`,
  }));
  await page.route("**/api/users", route => route.fulfill({ json: accounts }));
  await page.goto("/team");
  const header = page.getByRole("columnheader").getByRole("checkbox");
  await header.check();
  await page.getByRole("button", { name: "Next page" }).click();
  const visible = page.getByRole("row").getByRole("checkbox", { name: /^Select member-/ });
  await expect(visible.first()).toBeChecked();
  await visible.first().uncheck();
  await expect(header).toHaveJSProperty("indeterminate", true);
  const panel = await openColumnFilter(page, "Person");
  await panel.getByPlaceholder("Filter person…").fill("member-1@example.com");
  await panel.getByPlaceholder("Filter person…").press("Enter");
  await page.keyboard.press("Escape");
  await expect(page.getByText("1 selected", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Export CSV" }).click();
  await expect(page.getByRole("button", { name: "Export 1 row" })).toBeVisible();
});

test("Team toolbar searches brand assignments and the Person header searches names and emails", async ({ page }) => {
  await mockApp(page);
  await page.goto("/team");
  const search = page.getByPlaceholder("Filter people or brands…");
  await search.fill("Hirelala");
  await search.press("Enter");
  await expect(page.getByRole("row").filter({ hasText: person.email })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: admin.email })).toHaveCount(0);
  const panel = await openColumnFilter(page, "Person");
  const personSearch = panel.getByPlaceholder("Filter person…");
  await personSearch.fill("Hirelala");
  await personSearch.press("Enter");
  await expect(page.getByText("No matching people.")).toBeVisible();
  await panel.getByRole("button", { name: "Clear filter" }).click();
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("Hirelala");
  await page.getByRole("button", { name: "Export CSV" }).click();
  await expect(page.getByRole("button", { name: "Export 1 row" })).toBeVisible();
});

test("RSS connections are created in account Integrations and cannot be set up in brand settings", async ({ page }) => {
  const requests = await mockApp(page);
  const rss = { key: "rss", vendor: "RSS", vendor_url: "", display_name: "RSS feed", category: "brand",
    description: "Collect feed entries", scope: "account", requires_connection: false, credential_fields: [],
    config_fields: [{ key: "feeds", label: "Feeds", type: "string", default: "", options: [], help: "" }], features: [] };
  const bing = { ...rss, key: "bing_webmaster", vendor: "Microsoft", display_name: "Bing Webmaster", requires_connection: true };
  await page.route("**/api/integrations/providers", route => route.fulfill({ json: {
    categories: { brand: "Brand" }, planned: [], providers: [rss, bing],
  } }));
  await page.goto("/brand/mockreal/settings");
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  await expect(page.getByText("Website data sources", { exact: true })).toHaveCount(0);
  await expect(page.getByText("AI analyst", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /add rss/i })).toHaveCount(0);
  expect(requests.some(r => r.path === "/integrations/connections")).toBe(false);

  await page.goto("/providers");
  await expect(page.getByText("AI analyst", { exact: true })).toHaveCount(0);
  const table = page.getByRole("table").filter({ has: page.getByRole("button", { name: "Filter Provider", exact: true }) });
  await expect(table.getByText("Bing Webmaster")).toHaveCount(0);
  const bundled = table.getByRole("row").last();
  await expect(bundled).toContainText("RSS feed");
  await expect(table.getByRole("button", { name: "Add", exact: true })).toHaveCount(0);
  await bundled.getByRole("button", { name: "Configure RSS feed" }).click();
  const dialog = page.getByRole("dialog", { name: "Configure RSS feed" });
  await expect(dialog.getByText("Display name", { exact: true })).toHaveCount(0);
  await expect(dialog.getByText("Used by", { exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const saved = requests.find(r => r.path === "/integrations/configurations" && r.method === "PUT");
  expect(saved?.body).toEqual([{ provider_key: "rss", config: { feeds: "" } }]);
  await page.getByRole("link", { name: "Connections" }).click();
  await expect(page.getByRole("heading", { name: "Bing Webmaster" })).toBeVisible();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Configure Bing Webmaster" })).toBeVisible();
});

test("account administrator creation skips individual brand assignments", async ({ page }) => {
  const requests = await mockApp(page);
  await page.goto("/team");
  await page.getByRole("button", { name: "Add" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a person" });
  await dialog.getByLabel("Email", { exact: true }).fill("admin2@example.com");
  await dialog.getByLabel("Temporary password", { exact: true }).fill("temporary-password");
  await dialog.getByRole("radiogroup", { name: "MockReal role" }).getByRole("radio", { name: "Editor" }).check();
  await dialog.getByRole("combobox", { name: "Account role" }).selectOption("admin");
  await expect(dialog.getByRole("group", { name: "Brand access" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Add" }).click();
  await expect(dialog).toHaveCount(0);
  expect(requests.find(r => r.path === "/users" && r.method === "POST")?.body)
    .toMatchObject({ role: "admin", brand_assignments: [] });
  await expect(page.getByRole("row").filter({ hasText: "admin2@example.com" })).toContainText("All brands · Account administrator");
});

test("account administrators choose a website's Google connection and the shared analyst", async ({ page }) => {
  await mockApp(page);
  const modelOptions = ["openai", "gemini"].map(id => ({
    id, provider: id, label: id, available: true, can_analyze: true, model: id + "-visibility", analysis_model: id + "-analysis",
  }));
  let models = { analyst: { source: "openai", model: "openai-analysis" }, visibility: [{ source: "openai", model: "openai-visibility" }] };
  let grant = "grant-one";
  const options = ["grant-one", "grant-two"].map(id => ({
    connection_id: id, connection_name: id === "grant-one" ? "Google Search Console" : "Agency account", value: "sc-domain:mockreal.com", label: "mockreal.com", detail: "",
  }));
  await page.route("**/api/integrations/credential-lists", route => route.fulfill({ json: [
    { id: "Gemini", name: "Gemini", entries: [], environment: [], fields: [] },
  ] }));
  await page.route("**/api/integrations/llm-settings", route => {
    if (route.request().method() === "PUT") {
      models = route.request().postDataJSON();
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: { ...models, options: modelOptions } });
  });
  let catalogRefreshes = 0;
  let catalogReads = 0;
  await page.route("**/api/integrations/llm-settings/models?*", route => {
    if (new URL(route.request().url()).searchParams.has("refresh")) catalogRefreshes++;
    else catalogReads++;
    return route.fulfill({ json: catalogRefreshes ? ["custom-analysis", "second-model"] : ["second-model"] });
  });
  let reloads = 0;
  await page.route("**/api/integrations/property-bindings/refresh", route => {
    reloads++;
    return route.fulfill({ json: { errors: [] } });
  });
  await page.route("**/api/integrations/property-bindings", route => route.fulfill({ json: {
    domains: [{ id: "site-1", brand_name: "MockReal", hostname: "mockreal.com", base_url: "https://mockreal.com",
      gsc_property: options[0].value, gsc_connection_id: grant, ga4_property: "123", ga4_connection_id: "ga-grant", bing_site_url: null }],
    providers: { google_search_console: { connected: true, error: null, options }, google_analytics_4: { connected: true, error: null, options: [
      { connection_id: "ga-grant", connection_name: "Google Analytics 4", account_id: "456", value: "123", label: "MockReal (123)", detail: "Hireland · mockreal.com" },
    ] } },
  } }));
  await page.route("**/api/integrations/property-bindings/site-1", route => {
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ field: "gsc_property", value: options[0].value, connection_id: "grant-two" });
    grant = body.connection_id;
    return route.fulfill({ status: 204 });
  });
  await page.goto("/account");
  await expect(page.getByText("AI analyst", { exact: true })).toHaveCount(0);
  await page.goto("/providers");
  await page.getByRole("button", { name: "LLM settings" }).click();
  const drawer = page.getByRole("dialog", { name: "LLM settings" });
  const selector = drawer.getByLabel("Analysis provider");
  await selector.selectOption("gemini");
  await drawer.getByRole("button", { name: "Refresh analysis models" }).click();
  await drawer.getByLabel("Analysis model", { exact: true }).fill("custom-an");
  await expect(drawer.getByRole("option", { name: "second-model" })).toHaveCount(0);
  await drawer.getByRole("option", { name: "custom-analysis", exact: true }).click();
  expect(catalogRefreshes).toBe(1);
  await expect(drawer.getByLabel("Chat provider")).toHaveValue("");
  await drawer.getByLabel("Chat provider").selectOption("openai");
  await drawer.getByLabel("Chat model", { exact: true }).fill("chat-only");
  await drawer.getByRole("option", { name: "Use “chat-only”" }).click();
  await drawer.getByRole("button", { name: "Add model" }).click();
  await drawer.getByLabel("Visibility provider").last().selectOption("openai");
  await drawer.getByLabel("Visibility model", { exact: true }).last().fill("second");
  await drawer.getByRole("option", { name: "second-model", exact: true }).click();
  await drawer.getByRole("button", { name: "Save" }).click();
  await expect(drawer).toHaveCount(0);
  expect(models.visibility).toHaveLength(2);
  const previousReads = catalogReads;
  await page.getByRole("button", { name: "LLM settings" }).click();
  await expect(drawer.getByText("custom-analysis", { exact: true })).toBeVisible();
  expect(catalogReads).toBe(previousReads);
  expect(catalogRefreshes).toBe(1);
  await drawer.getByRole("button", { name: "Cancel" }).click();
  const connectionProviders = [
    { key: "bing_webmaster", display_name: "Bing Webmaster Tools" },
    { key: "google_search_console", display_name: "Google Search Console" },
    { key: "google_analytics_4", display_name: "Google Analytics 4" },
  ];
  await page.route("**/api/integrations/providers", route => route.fulfill({ json: { providers: connectionProviders.map(p => ({ ...p, requires_connection: true, credential_fields: [{ key: "service_account_json", label: "Service account JSON", help: "" }, { key: "client_secret", label: "OAuth client secret" }], config_fields: [] })) } }));
  await page.route("**/api/integrations/connections", route => route.fulfill({ json: [{ id: "ga-grant", google_grant_id: "grant-one", provider_key: "google_analytics_4", provider_account_id: "118000000000415", display_name: "Google Analytics 4",
    is_enabled: true, status: "healthy", config: { auth_mode: "oauth" }, credential_preview: {} }, ...options.map(o => ({
    id: o.connection_id, provider_key: "google_search_console", display_name: o.connection_name, provider_account_id: o.connection_id === "grant-one" ? "118000000000415" : "987654321012345",
    is_enabled: true, status: "healthy", config: { auth_mode: o.connection_id === "grant-one" ? "oauth" : "service_account" }, credential_preview: {},
  }))] }));
  await page.goto("/connections");
  const analyticsLogins = page.getByRole("list", { name: "Google GA4 & Search Console connections" });
  const loginId = analyticsLogins.getByText("11800...00415", { exact: true });
  await loginId.hover();
  await expect(page.getByRole("tooltip")).toHaveText("118000000000415");
  await loginId.focus();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(analyticsLogins).not.toContainText("456");
  await expect(page.getByRole("table").getByRole("link", { name: "MockReal", exact: true })).toHaveAttribute("href", "https://mockreal.com");
  const property = page.getByRole("combobox", { name: "Search Console property for mockreal.com" });
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(["Google GA4 & Search Console", "Bing Webmaster Tools"]);
  for (const heading of await page.getByRole("heading", { level: 2 }).all()) {
    await expect(heading.locator("img")).toHaveAttribute("src", /\/logos\/dashboard-icons\/(google|microsoft-bing)\.svg$/);
    await expect.poll(() => heading.locator("img").evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const fillsHeading = await heading.evaluate(el => Math.abs(el.firstElementChild!.getBoundingClientRect().width - el.clientWidth) < 1);
    expect(fillsHeading).toBe(true);
  }
  const accounts = page.getByRole("heading", { name: "Google GA4 & Search Console", exact: true }).locator("..");
  await expect(accounts.getByRole("listitem").first()).toContainText("11800...00415");
  await expect(accounts).toContainText("98765...12345");
  await expect(accounts.getByText("OAuth", { exact: true })).toBeVisible();
  await expect(accounts.getByText("Service Account", { exact: true })).toBeVisible();
  await expect(accounts.getByRole("button", { name: "Edit" })).toHaveCount(0);
  await page.route("**/api/integrations/connections/grant-one/check", r => r.fulfill({ json: { ok: true, message: "Grant verified" } }));
  await accounts.getByRole("button", { name: "Test connection" }).first().click();
  await expect(accounts.getByText("Grant verified")).toBeVisible();
  await expect(accounts.getByRole("listitem").first()).not.toContainText("GSC");
  await expect(page.getByText("Hireland · mockreal.com", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("combobox").first()).toHaveAccessibleName("Analytics property for mockreal.com");
  const serviceKey = JSON.stringify({ type: "service_account", client_email: "service@example.test", private_key: "test-only", token_uri: "https://oauth2.googleapis.com/token" });
  {
    const key = "google_search_console", name = "Google GA4 & Search Console";
    const card = page.getByRole("heading", { name, exact: true }).locator("..");
    await card.getByRole("button", { name: "Add", exact: true }).click();
    const modal = page.getByRole("dialog", { name: `Add ${name}` });
    await expect(modal.getByRole("textbox")).toHaveCount(1);
    await expect(modal.getByRole("combobox")).toHaveCount(0);
    await expect(modal.getByRole("button", { name: "Save" })).toBeDisabled();
    await modal.getByLabel("Service account JSON").fill(serviceKey);
    await page.route("**/api/integrations/providers/google_*/test", route => {
      expect(route.request().postDataJSON()).toMatchObject({ config: { auth_mode: "service_account" }, credentials: { service_account_json: serviceKey } });
      return route.fulfill({ json: { ok: true, message: "Access verified" } });
    });
    await modal.getByRole("button", { name: "Test", exact: true }).click();
    await expect(modal.getByRole("status")).toHaveText("Access verified Access verified");
    const created = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/api/integrations/connections"));
    await modal.getByRole("button", { name: "Save" }).click();
    expect((await created).postDataJSON()).toEqual({ provider_key: key, config: { auth_mode: "service_account" }, credentials: { service_account_json: serviceKey } });
    await expect(modal).toHaveCount(0);
  }
  const ga4 = page.getByRole("combobox", { name: "Analytics property for mockreal.com" });
  await ga4.click();
  await expect(page.getByText("GA4 name", { exact: true })).toHaveCount(1);
  await expect(page.getByRole("option", { name: "MockReal 456 / 123" })).toBeVisible();
  await ga4.press("Escape");
  await property.click();
  await expect(page.getByText("GSC name", { exact: true })).toHaveCount(1);
  await expect(page.getByRole("option", { name: "mockreal.com grant-on", exact: true })).toBeVisible();
  await page.getByRole("option", { name: "mockreal.com grant-tw", exact: true }).click();
  await expect.poll(() => grant).toBe("grant-two");
  await page.goto("/providers");
  await page.getByRole("button", { name: "LLM settings" }).click();
  await expect(selector).toHaveValue("gemini");
  await expect(drawer.getByLabel("Chat provider")).toHaveValue("openai");
  await expect(drawer.getByText("chat-only", { exact: true })).toBeVisible();
  await expect(drawer.getByText("custom-analysis", { exact: true })).toBeVisible();
  await expect(drawer.getByText("second-model", { exact: true })).toBeVisible();
  await page.goto("/connections");
  await expect(page.getByRole("cell").filter({ has: property })).toContainText("grant-tw");
  expect(reloads).toBe(0);
  await page.getByRole("button", { name: "Reload properties" }).click();
  await expect.poll(() => reloads).toBe(1);
  await expect(page.getByRole("cell").filter({ has: property })).toContainText("grant-tw");
});

test("brand chat answers follow-ups, keeps the conversation when collapsed and resets on brand switch", async ({ page }) => {
  await mockApp(page);
  const messages: {question: string; conversation_id: string; request_id: string}[] = [];
  await page.route("**/api/brands/mockreal-id/chat", route => {
    messages.push(route.request().postDataJSON());
    return route.fulfill({ json: { answer: "Organic sessions fell by 18.", conversation_id: "saved-chat", sources: [{ label: "Monthly website traffic", path: "/overview" }] } });
  });
  await page.route("**/api/brands/mockreal-id/chat/conversations/saved-chat", route => route.fulfill({ json: {
    id: "saved-chat", exchanges: [{ question: messages[0].question, answer: "Organic sessions fell by 18.",
      request_id: messages[0].request_id, status: "complete", sources: [{ label: "Monthly website traffic", path: "/overview" }] }],
  } }));
  await page.goto("/brand/mockreal/overview");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await page.getByRole("button", { name: "Why did traffic change last month?" }).click();
  await expect(page.getByText("Organic sessions fell by 18.", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Monthly website traffic" })).toHaveAttribute("href", "/brand/mockreal/overview");
  await page.getByRole("button", { name: "Collapse brand chat" }).click();
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await page.reload();
  await expect(page.getByText("Organic sessions fell by 18.", { exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "Question about this brand" }).fill("Which landing page?");
  await page.getByRole("button", { name: "Send question" }).click();
  await expect.poll(() => messages.length).toBe(2);
  expect(messages[0].conversation_id).toBeNull();
  expect(messages[1].conversation_id).toBe("saved-chat");
  expect(messages[1].request_id).not.toBe(messages[0].request_id);
  await page.getByLabel("Current brand").selectOption(hirelala.id);
  await expect(page.getByRole("textbox", { name: "Question about this brand" })).toBeVisible();
  await expect(page.getByText("Organic sessions fell by 18.", { exact: true })).toHaveCount(0);
  await page.goto("/account");
  await expect(page.getByRole("heading", { name: /^Account/, level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Ask", exact: true })).toHaveCount(0);
});

test("brand chat uses the latest workspace position and sends Markdown for page questions", async ({ page }) => {
  await mockApp(page);
  await page.setViewportSize({ width: 1360, height: 720 });
  const snapshots: { url: string; title: string; section: string; scroll_percent: number; markdown?: string }[] = [];
  const taskTitle = "Repair canonical links";
  await page.route("**/api/brands/mockreal-id/plan", route => route.fulfill({ json: {
    summary: {}, setup: [], business: [], strategy: [], routine: [], manual: [], members: [],
    fix: [{ id: "links", seq: 7, title: taskTitle, section: "fix", category: "website", cadence: "once", status: "done" }],
  } }));
  await page.route("**/api/brands/mockreal-id/chat", route => {
    snapshots.push(route.request().postDataJSON().page_context);
    return route.fulfill({ json: { answer: `Chat reply ${snapshots.length}`, conversation_id: "saved-chat", sources: [] } });
  });
  await page.goto("/brand/mockreal/overview?access_token=test-only-secret");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const question = page.getByRole("textbox", { name: "Question about this brand" });
  await expect(page.getByRole("region", { name: "Brand chat" }).locator("form")).toHaveCSS("border-top-width", "0px");
  async function ask(text: string) {
    const count = snapshots.length + 1;
    await question.fill(text);
    await question.press("Enter");
    await expect(page.getByText(`Chat reply ${count}`, { exact: true })).toBeVisible();
    return snapshots[count - 1];
  }

  const general = await ask("Write a birthday greeting for my cousin.");
  expect(general).toMatchObject({ url: "/brand/mockreal/overview", title: "Overview", scroll_percent: 0 });
  expect(general.markdown).toBeUndefined();

  const main = page.getByRole("main");
  await main.evaluate(el => { el.scrollTop = el.scrollHeight; });
  const report = await ask("Explain the section I am looking at.");
  expect(report.scroll_percent).toBe(100);
  expect(report.section).toBeTruthy();
  expect(report.markdown).toMatch(/^## Traditional search/m);
  expect(report.markdown).not.toContain("Chat reply 1");

  await page.getByRole("navigation").getByRole("link", { name: "Growth Plan" }).click();
  await expect(page.getByRole("heading", { name: "Your growth plan" })).toBeVisible();
  await main.getByText("Total", { exact: true }).click();
  await expect(main.getByRole("button", { name: taskTitle })).toBeVisible();
  const plan = await ask("Why repair canonical links?");
  expect(plan.url).toBe("/brand/mockreal/plan?status=all");
  expect(plan.markdown).toContain("# Your growth plan");
  expect(plan.markdown).toContain(taskTitle);
  expect(plan.markdown).not.toContain("## Traditional search");
});

test("mobile brand chat keeps a failed question available to retry", async ({ page }) => {
  await mockApp(page, { viewer: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const attempts: { request_id: string; page_context: { markdown?: string } }[] = [];
  await page.route("**/api/brands/mockreal-id/chat", route => {
    attempts.push(route.request().postDataJSON());
    return attempts.length === 1
      ? route.fulfill({ status: 502, json: { detail: "The analyst is unavailable." } })
      : route.fulfill({ json: { answer: "Review plan item 3.", sources: [{ label: "Growth Plan", path: "/plan" }] } });
  });
  await page.goto("/brand/mockreal/overview");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "Brand chat" });
  await drawer.getByRole("textbox").fill("Summarize this page.");
  await drawer.getByRole("button", { name: "Send question" }).click();
  await expect(drawer.getByRole("alert")).toHaveText("The analyst is unavailable.");
  await expect(drawer.getByRole("textbox")).toHaveValue("Summarize this page.");
  await drawer.getByRole("button", { name: "Send question" }).click();
  await expect(drawer.getByText("Review plan item 3.")).toBeVisible();
  expect(attempts[0].page_context.markdown).toContain("# Overview");
  expect(attempts[1].request_id).toBe(attempts[0].request_id);
  await drawer.getByRole("button", { name: "Collapse brand chat" }).click();
  await expect(drawer).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Ask", exact: true })).toBeVisible();
});

test("brand chat renders Markdown while streaming and when the response finishes", async ({ page }) => {
  await mockApp(page);
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    window.fetch = (url, init) => {
      if (!String(url).endsWith("/chat")) return fetch(url, init);
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"type":"report","label":"Growth Plan"}\n\n'));
          (window as any).sendChatChunk = (chunk: string) => controller.enqueue(encoder.encode(chunk));
        },
      });
      return Promise.resolve(new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
    };
  });
  await page.goto("/brand/mockreal/overview");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await page.getByRole("button", { name: "What should I work on first?" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Checking Growth Plan" })).toBeVisible();
  await page.evaluate(() => (window as any).sendChatChunk('data: {"type":"te'));
  await page.evaluate(() => (window as any).sendChatChunk('xt","text":"## Next steps\\n\\n- **Review"}\n\n'));
  const log = page.getByRole("log");
  await expect(log.getByRole("heading", { name: "Next steps", level: 2 })).toBeVisible();
  await page.evaluate(() => (window as any).sendChatChunk('data: {"type":"text","text":" the plan**"}\n\n'));
  await expect(log.getByRole("listitem").locator("strong")).toHaveText("Review the plan");
  await expect(page.getByRole("textbox", { name: "Question about this brand" })).toHaveAttribute("readonly", "");
  const answer = [
    "## Next steps", "- **Review the plan**", "Compare [traffic](https://example.com/traffic) with `visits`.",
    "| Channel | Visits |\n| --- | ---: |\n| Organic | 18 |",
    '<input aria-label="Embedded control">', "[Unsupported link](data:text/plain,example)",
  ].join("\n\n");
  await page.evaluate(answer => (window as any).sendChatChunk("data: " + JSON.stringify({
    type: "done", conversation_id: "saved-chat", answer, sources: [{ label: "Growth Plan", path: "/plan" }],
  }) + "\n\n"), answer);
  await expect(log.getByRole("link", { name: "Growth Plan" })).toBeVisible();
  await expect(log.getByRole("link", { name: "traffic" })).toHaveAttribute("href", "https://example.com/traffic");
  await expect(log.locator("code")).toHaveText("visits");
  await expect(log.getByRole("table").getByRole("cell", { name: "18" })).toBeVisible();
  await expect(log.locator("input, a[href^='data:']")).toHaveCount(0);
});

test("brand chat history survives reload and supports reopening, creating and deleting chats", async ({ page }) => {
  await mockApp(page);
  const base = "/api/brands/mockreal-id/chat/conversations";
  const old = { id: "old-chat", title: "Traffic last month", updated_at: admin.created_at };
  const fresh = { ...old, id: "new-chat", title: "New chat" };
  let history = [old];
  await page.route("**" + base, route => {
    if (route.request().method() === "POST") {
      history = [fresh, ...history];
      return route.fulfill({ json: fresh });
    }
    return route.fulfill({ json: history });
  });
  await page.route("**" + base + "/old-chat", route => {
    if (route.request().method() === "DELETE") {
      history = history.filter(c => c.id !== old.id);
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: { ...old, exchanges: [{ question: old.title, answer: "**Organic traffic rose.**",
      sources: [{ label: "Website analytics", path: "/overview" }], status: "complete", request_id: "first" }] } });
  });
  await page.goto("/brand/mockreal/overview");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByText("Organic traffic rose.")).toBeVisible();
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  const question = page.getByRole("textbox", { name: "Question about this brand" });
  await question.fill("Unsent question");
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Chat history" })).toBeVisible();
  expect(history).toEqual([old]);
  await page.reload();
  await expect(page.getByRole("button", { name: "Why did traffic change last month?" })).toBeVisible();
  await expect(page.getByText("Organic traffic rose.")).toHaveCount(0);
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByRole("button", { name: /^Traffic last month/ }).click();
  await expect(page.getByText("Organic traffic rose.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("log").locator("strong")).toHaveText("Organic traffic rose.");
  await expect(page.getByRole("log").getByRole("link", { name: "Website analytics" })).toBeVisible();
  await page.getByRole("button", { name: "History", exact: true }).click();
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Delete Traffic last month" }).click();
  await expect(page.getByRole("button", { name: /^Traffic last month/ })).toHaveCount(0);
  expect(history).toEqual([]);
});

test("switching accounts shows only that account's brands and survives refresh", async ({ page }) => {
  await mockApp(page);
  const own = { id: "own", name: "Gary", email: admin.email, is_own: true, role: "admin" };
  const client = { id: "client", name: "Client", email: "client@example.com", is_own: false, role: "member" };
  let joined = true;
  await page.route("**/api/auth/accounts", route => route.fulfill({ json: joined ? [own, client] : [own] }));
  await page.route("**/api/auth/accounts/client/membership", route => {
    expect(route.request().method()).toBe("DELETE");
    joined = false;
    return route.fulfill({ status: 204 });
  });
  await page.route("**/api/brands", route => route.fulfill({
    json: route.request().headers()["x-account-id"] === client.id ? [hirelala] : [mockreal],
  }));
  for (const path of ["/providers", "/team", "/account"]) {
    await page.goto(path);
    await expect(page.locator("aside").getByRole("button", { name: "Switch account" })).toBeVisible();
  }
  await page.getByLabel("Display name").fill("Agency");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(page.getByText("Current password")).toHaveCount(0);
  await page.locator('aside a[href="/profile"]').click();
  await expect(page.getByRole("heading", { name: "Profile", exact: true })).toBeVisible();
  await expect(page.getByText("Current password")).toBeVisible();
  await expect(page.locator("aside").getByRole("button", { name: "Switch account" })).toBeVisible();
  await page.goto("/brand/mockreal/overview");
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Switch account", includeHidden: true })).toHaveCount(0);
  await page.locator("aside").getByRole("link", { name: "Back to brands" }).click();
  const switcher = page.locator("aside").getByRole("button", { name: "Switch account" });
  await switcher.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Switch account");
  await switcher.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: /Your account/ })).toHaveAttribute("aria-current", "true");
  await dialog.getByRole("button", { name: /^Client.*client@example.com/ }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("link", { name: "Open Hirelala" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open MockReal" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("link", { name: "Open Hirelala" })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileSwitcher = page.locator("header").getByRole("button", { name: "Switch account" });
  await expect(page.locator("header").getByText("Client", { exact: true })).toBeVisible();
  await mobileSwitcher.focus();
  await expect(page.getByRole("tooltip")).toHaveText("Switch account");
  await mobileSwitcher.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await mobileSwitcher.click();
  await expect(dialog.getByRole("button", { name: /^Client.*client@example.com/ })).toHaveAttribute("aria-current", "true");
  const leave = dialog.getByRole("button", { name: "Leave account client@example.com" });
  await expect(dialog.getByRole("button", { name: `Leave account ${admin.email}` })).toHaveCount(0);
  page.once("dialog", d => d.dismiss());
  await leave.click();
  await expect(leave).toBeVisible();
  page.once("dialog", d => d.accept());
  await leave.click();
  await expect(page.getByRole("link", { name: "Open MockReal" })).toBeVisible();
  await expect(mobileSwitcher).toHaveCount(0);
});

test("SerpApi lists each AI connection by surface under one vendor heading", async ({ page }) => {
  await mockApp(page);
  const provider = { key: "serpapi_ai", display_name: "SerpApi AI surfaces (AI Overview / AI Mode / Gemini / Copilot)",
    vendor: "SerpApi", category: "ai", features: [], requires_connection: true, credential_fields: [],
    config_fields: [{ key: "surface", type: "select", label: "Surface", default: "google_ai_overview", options: ["google_ai_overview", "bing_copilot", "google_gemini"] }] };
  await page.route("**/api/integrations/providers", r => r.fulfill({ json: { providers: [provider,
    { ...provider, key: "serpapi_youtube", config_fields: [], category: "brand", display_name: "YouTube search (SerpApi)" }], categories: {}, planned: [] } }));
  const base = { provider_key: provider.key, status: "healthy", is_enabled: true };
  await page.route("**/api/integrations/connections", r => r.fulfill({ json: [
    { ...base, id: "a", display_name: "SerpApi AI surfaces (AI Overview / AI Mode / Copilot)", config: { surface: "bing_copilot" } },
    { ...base, id: "b", display_name: "SerpApi — Google Gemini", config: { surface: "google_gemini" } },
    { ...base, id: "c", provider_key: "serpapi_youtube", display_name: "Campaign (SerpApi)", config: {} },
  ] }));
  await page.route("**/api/integrations/credential-lists", route => route.fulfill({ json: [
    { id: "SerpApi", name: "SerpApi", provider_keys: [provider.key, "serpapi_youtube"],
      connection_ids: ["a", "b", "c"], entries: [], environment: [], fields: [{ key: "api_key", label: "API key", secret: true }] },
  ] }));
  await page.goto("/providers");
  await page.getByRole("button", { name: "Configure SerpApi" }).click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByRole("heading", { name: "AI surfaces" })).toHaveCount(2);
  await expect(drawer.getByText("Copilot", { exact: true })).toBeVisible();
  await expect(drawer.getByText("Gemini", { exact: true })).toBeVisible();
  await expect(drawer.getByRole("heading", { name: "YouTube search" })).toBeVisible();
  await drawer.getByRole("button", { name: "Add surface" }).click();
  await expect(drawer.getByRole("heading", { name: "AI surfaces" })).toHaveCount(3);
});

test("the notification bell opens the paginated feed and updates its unread count", async ({ page }) => {
  await mockApp(page);
  const items = Array.from({ length: 31 }, (_, i) => ({
    id: String(i), title: `Alert ${i + 1}`, severity: "info", body: null, created_at: admin.created_at,
    read_at: null as string | null, brand_id: mockreal.id, link: "/jobs",
  }));
  await page.route(/\/api\/notifications(?:[/?].*)?$/, async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/read-all")) {
      items.forEach(n => { n.read_at = admin.created_at; });
      return route.fulfill({ json: { updated: items.length } });
    }
    if (url.pathname.endsWith("/read")) {
      const item = items.find(n => n.id === url.pathname.split("/").at(-2))!;
      item.read_at = admin.created_at;
      return route.fulfill({ json: item });
    }
    const offset = Number(url.searchParams.get("offset"));
    const limit = Number(url.searchParams.get("limit"));
    return route.fulfill({ json: { unread: items.filter(n => !n.read_at).length, total: items.length, items: items.slice(offset, offset + limit) } });
  });
  await page.goto("/");
  await page.getByRole("link", { name: "Notifications (31 unread)" }).click();
  await expect(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
  await expect(page.getByText("1–25 of 31")).toBeVisible();
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByText("26–31 of 31")).toBeVisible();
  await expect(page.getByRole("link", { name: "Alert 31" })).toHaveAttribute("href", "/brand/mockreal/jobs");
  await page.getByRole("button", { name: "Mark read", exact: true }).first().click();
  await expect(page.getByRole("link", { name: "Notifications (30 unread)" })).toBeVisible();
  await page.getByLabel("Per page").selectOption("10");
  await expect(page.getByText("1–10 of 31")).toBeVisible();
  await page.getByRole("button", { name: "Mark all read" }).click();
  await expect(page.getByRole("link", { name: "Notifications", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Mark read", exact: true })).toHaveCount(0);
});

test("Providers lists plain provider names, environment fallbacks and add/delete actions", async ({ page }) => {
  await mockApp(page);
  let entries: {id: string; preview: string; last_test?: { ok: boolean; checked_at: string }}[] = [];
  const field = { key: "api_key", label: "API key", secret: true };
  await page.route("**/api/integrations/credential-lists", route => route.fulfill({ json: [
    ...["Perplexity", "OpenRouter", "Claude", "OpenAI"].map(name => ({ id: name, name, entries: [], environment: [], fields: [field] })),
    { id: "Instagram", name: "Instagram", entries: [], environment: [], environment_variables: ["INSTAGRAM_USER_ID", "INSTAGRAM_ACCESS_TOKEN"],
      fields: [{ key: "user_id", label: "Instagram professional account ID", secret: false }, { key: "access_token", label: "Facebook user access token", secret: true }] },
    { id: "Google", name: "Google", entries, environment: ["GOOGLE_API_KEY"], fields: [field] },
    { id: "OpenAI-compatible API", name: "OpenAI-compatible API", entries: [], environment: [], fields: [field] },
    { id: "Gemini", name: "Gemini", entries: [], environment: [], environment_variables: ["GEMINI_API_KEY"], fields: [field] },
  ] }));
  await page.route("**/api/integrations/credential-lists/Google", route => {
    expect(route.request().postDataJSON()).toEqual({ credentials: { api_key: "example" } });
    entries = [{ id: "1", preview: "*******" }];
    return route.fulfill({ json: { id: "1" } });
  });
  let credentialAccepted = true;
  await page.route("**/api/integrations/credential-lists/Google/1/test", route => {
    entries[0].last_test = { ok: credentialAccepted, checked_at: new Date().toISOString() };
    return route.fulfill({ json: { ok: credentialAccepted } });
  });
  await page.route("**/api/integrations/credential-lists/Google/1", route => {
    entries = [];
    return route.fulfill({ status: 204 });
  });
  await page.goto("/providers");
  await expect(page).toHaveURL(/\/providers$/);
  await expect(page.getByRole("heading", { name: /^Providers/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "Credentials", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Providers", exact: true }).click();
  const google = page.getByRole("row").filter({ has: page.getByRole("cell", { name: "Google", exact: true }) });
  const llm = page.getByRole("rowgroup", { name: "LLM", exact: true });
  const instagram = page.getByRole("rowgroup", { name: "Social platforms" }).getByRole("row").filter({ hasText: "Instagram" });
  await expect(instagram).toHaveCSS("opacity", "0.6");
  await expect(google).toHaveCSS("opacity", "1");
  await instagram.getByRole("button", { name: "Add", exact: true }).click();
  await expect(instagram.getByLabel("Instagram professional account ID")).toBeVisible();
  await expect(instagram.getByLabel("Facebook user access token")).toHaveAttribute("type", "password");
  await instagram.getByRole("button", { name: "Cancel" }).click();
  const sectionHeader = llm.locator('th[scope="rowgroup"]');
  await expect(sectionHeader).toHaveAttribute("colspan", "4");
  await expect(llm.getByRole("button", { name: /^Configure/ })).toHaveCount(0);
  const heights = await page.locator('th[scope="rowgroup"]').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height));
  expect(new Set(heights).size).toBe(1);
  const wasDark = await page.locator("html").evaluate(el => el.classList.contains("dark"));
  for (const dark of [false, true]) {
    await page.locator("html").evaluate((el, value) => el.classList.toggle("dark", value), dark);
    const columnHeaderColor = await page.locator("table thead").evaluate(el => getComputedStyle(el).backgroundColor);
    await expect(sectionHeader).not.toHaveCSS("background-color", columnHeaderColor);
  }
  await page.locator("html").evaluate((el, value) => el.classList.toggle("dark", value), wasDark);
  await expect(llm.getByRole("cell", { name: "Gemini", exact: true })).toBeVisible();
  await expect(llm.getByRole("cell", { name: "Claude", exact: true }).locator("img")).toHaveAttribute("src", "/logos/dashboard-icons/claude-ai.svg");
  await expect(llm.locator("td:first-child")).toHaveText([
    "OpenAI", "Claude", "Gemini", "OpenRouter", "Perplexity", "OpenAI-compatible API",
  ]);
  await expect(page.getByRole("rowgroup", { name: "Search and web data" }).getByRole("cell", { name: "Google", exact: true })).toBeVisible();
  await expect(google.locator("code + svg").first()).toHaveAttribute("aria-label", "Environment variable set");
  await expect(google).toContainText("GOOGLE_API_KEY");
  const margins = await page.getByRole("table").getByRole("button", { name: "Add", exact: true }).evaluateAll(buttons =>
    buttons.map(button => {
      const cell = button.closest("td")!;
      return button.getBoundingClientRect().left - cell.getBoundingClientRect().left - parseFloat(getComputedStyle(cell).paddingLeft);
    }));
  await expect(google.getByRole("button", { name: "Add", exact: true })).toHaveCSS("border-left-width", "0px");
  expect(margins.every(margin => Math.abs(margin) < 1)).toBe(true);
  await google.getByRole("button", { name: "Add", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveCount(0);
  await expect(google.getByLabel("API key", { exact: true })).toBeFocused();
  await google.getByLabel("API key", { exact: true }).fill("example");
  await google.getByRole("button", { name: "Save", exact: true }).click();
  await expect(google.getByRole("listitem")).toHaveCount(1);
  await expect(google.getByRole("status")).toHaveText("Untested");
  const testButton = google.getByRole("button", { name: "Test", exact: true });
  await page.getByText("GOOGLE_API_KEY", { exact: true }).hover();
  await expect(testButton).toHaveCSS("opacity", "0");
  await google.getByRole("listitem").hover();
  await expect(testButton).toHaveCSS("opacity", "1");
  await testButton.click();
  await expect(google.getByRole("status")).toHaveText("verified");
  await page.reload();
  await expect(google.getByRole("status")).toHaveText("verified");
  await expect(page.getByText("GEMINI_API_KEY")).toBeVisible();
  await google.getByRole("listitem").hover();
  credentialAccepted = false;
  await testButton.click();
  await expect(google.getByRole("status")).toHaveText("failed");
  await page.reload();
  await expect(google.getByRole("status")).toHaveText("failed");
  await google.getByRole("listitem").hover();
  const trash = google.getByRole("button", { name: "Delete credential" });
  await trash.click();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  expect(entries).toHaveLength(1);
  await google.getByRole("listitem").hover();
  await trash.click();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(google.getByRole("listitem")).toHaveCount(0);
  await google.getByText("GOOGLE_API_KEY", { exact: true }).hover();
  await expect(page.getByRole("tooltip")).toHaveText("Environment variable set");
  const compatible = page.getByRole("row").filter({ hasText: "OpenAI-compatible API" });
  await compatible.getByRole("button", { name: "Add" }).click();
  await expect(compatible.getByLabel("Endpoint", { exact: true })).toBeFocused();
  await expect(compatible.getByLabel("API key", { exact: true })).toBeVisible();
  await compatible.getByRole("button", { name: "Cancel" }).click();
  await expect(compatible.getByRole("button", { name: "Add" })).toBeFocused();
});

test("Ahrefs drawer saves both services together and preserves edits on failure", async ({ page }) => {
  await mockApp(page);
  const providers = [
    { key: "ahrefs_backlinks", display_name: "Ahrefs API v3", field: "limit", label: "Referring domains per sync" },
    { key: "ahrefs_keywords", display_name: "Ahrefs Keywords & Site Explorer", field: "ranked_limit", label: "Ranked keywords per host" },
  ].map(p => ({ ...p, vendor: "Ahrefs", credential_fields: [],
    config_fields: [{ key: p.field, label: p.label, type: "number", default: 500, options: [] }] }));
  const connections: { id: string; provider_key: string; config: Record<string, number> }[] = [{ id: "backlinks", provider_key: providers[0].key, config: { limit: 100 } }];
  await page.route("**/api/integrations/credential-lists", route => route.fulfill({ json: [
    { id: "Ahrefs", name: "Ahrefs", provider_keys: providers.map(p => p.key), connection_ids: connections.map(c => c.id),
      environment: [], entries: [], fields: [] },
  ] }));
  await page.route("**/api/integrations/providers", route => route.fulfill({ json: { providers } }));
  await page.route("**/api/integrations/connections", route => route.fulfill({ json: connections }));
  let attempts = 0;
  await page.route("**/api/integrations/configurations", route => {
    const changes = route.request().postDataJSON();
    expect(changes).toEqual([
      { provider_key: providers[0].key, connection_id: "backlinks", config: { limit: 50 } },
      { provider_key: providers[1].key, config: { ranked_limit: 250 } },
    ]);
    if (++attempts === 1) return route.fulfill({ status: 409, json: { detail: "Conflict saving settings" } });
    connections[0].config = changes[0].config;
    connections.push({ id: "keywords", provider_key: providers[1].key, config: changes[1].config });
    return route.fulfill({ status: 204 });
  });
  await page.goto("/providers");
  const configure = page.getByRole("button", { name: "Configure Ahrefs" });
  await configure.click();
  const drawer = page.getByRole("dialog", { name: "Configure Ahrefs" });
  await expect(drawer.getByRole("heading", { name: "API v3", exact: true })).toBeVisible();
  await expect(drawer.getByRole("heading", { name: "Keywords & Site Explorer" })).toBeVisible();
  const limit = drawer.getByLabel("Referring domains per sync");
  const keywords = drawer.getByLabel("Ranked keywords per host");
  await expect(limit).toHaveValue("100");
  await keywords.fill("250");
  await limit.fill("50");
  const save = drawer.getByRole("button", { name: "Save", exact: true });
  await expect(save).toHaveCount(1);
  await save.click();
  await expect(drawer.getByText("Conflict saving settings")).toBeVisible();
  await expect(keywords).toHaveValue("250");
  await save.click();
  await expect(drawer).toHaveCount(0);
  await configure.click();
  await expect(limit).toHaveValue("50");
  await expect(keywords).toHaveValue("250");
});

test("scrolling the configurations table keeps the sidebar anchored to the viewport", async ({ page }) => {
  await mockApp(page);
  await page.setViewportSize({ width: 1440, height: 800 });
  await page.route("**/api/integrations/credential-lists", route => route.fulfill({ json:
    Array.from({ length: 45 }, (_, i) => ({ id: String(i), name: "Provider " + i, provider_keys: [],
      fields: [], entries: [], environment: [], environment_variables: [] })) }));
  await page.goto("/providers");
  await expect(page.getByText("Provider 44", { exact: true })).toBeAttached();
  const main = page.getByRole("main");
  await expect(main).toHaveCSS("overscroll-behavior-y", "contain");
  await expect(page.locator("html")).toHaveCSS("overscroll-behavior-y", "none");
  await main.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await main.hover();
  await page.mouse.wheel(0, 1600);
  await page.mouse.wheel(0, 1600);
  await page.mouse.wheel(0, -300);
  await page.mouse.wheel(0, -300);
  await expect.poll(() => main.evaluate(el => el.scrollTop + el.clientHeight < el.scrollHeight)).toBe(true);
  await expect.poll(() => page.locator("aside").evaluate(el =>
    [el.getBoundingClientRect().top, el.getBoundingClientRect().bottom - innerHeight, window.scrollY,
      document.documentElement.scrollHeight - innerHeight])).toEqual([0, 0, 0, 0]);
});

test("search providers follow the configured order and LinkedIn search can use Apify defaults", async ({ page }) => {
  await mockApp(page);
  const names = ["Google", "SerpApi", "DataForSEO", "Ahrefs", "Semrush", "Apify"];
  const providers = [
    { key: "apify_linkedin_posts", display_name: "LinkedIn post search" },
    { key: "apify_semrush_backlinks", display_name: "Backlinks" },
  ].map(p => ({ ...p, vendor: "Apify", credential_fields: [{ key: "apify_token" }],
    config_fields: [{ key: "max_posts", type: "number", label: "Maximum posts", default: 25 }] }));
  await page.route("**/api/integrations/providers", r => r.fulfill({ json: { providers } }));
  await page.route("**/api/integrations/credential-lists", r => r.fulfill({ json: [...names].reverse().map(name => ({
    id: name, name, provider_keys: name === "Apify" ? providers.map(p => p.key) : [], entries: [], fields: [], environment: [],
  })) }));
  let saved: unknown;
  await page.route("**/api/integrations/configurations", r => {
    saved = r.request().postDataJSON();
    return r.fulfill({ status: 204 });
  });
  await page.goto("/providers");
  const group = page.getByRole("rowgroup", { name: "Search and web data" });
  await expect(group.locator("td:first-child")).toHaveText(names);
  await group.getByRole("button", { name: "Configure Apify" }).click();
  await page.getByLabel("Enable LinkedIn post search").check();
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(saved).toEqual([{ provider_key: "apify_linkedin_posts", config: { max_posts: 25 } }]);
});

test("Bing supports separate accounts and opens OAuth in a new tab", async ({ page, context }) => {
  await mockApp(page);
  const name = "Bing Webmaster Tools";
  const accounts = ["first-bing", "second-bing"].map(id => ({
    id, provider_key: "bing_webmaster", display_name: name, is_enabled: true, status: "healthy",
    config: {}, credential_preview: { api_key: "masked" },
  }));
  await page.route("**/api/integrations/providers", r => r.fulfill({ json: { providers: [{
    key: "bing_webmaster", display_name: name, requires_connection: true, credential_fields: [], config_fields: [],
  }] } }));
  await page.route("**/api/integrations/connections", r => r.fulfill({ json: accounts }));
  await page.route("**/api/integrations/bing/status", r => r.fulfill({ json: { configured: true } }));
  await page.route("**/api/integrations/bing/connect", r => r.fulfill({ json: { auth_url: "https://www.bing.com/webmasters/oauth/authorize" } }));
  await context.route("https://www.bing.com/webmasters/oauth/authorize", r => r.fulfill({ body: "Consent" }));
  let bound = "";
  await page.route("**/api/integrations/property-bindings", r => r.fulfill({ json: {
    domains: [{ id: "example", hostname: "example.com", brand_name: "Example", base_url: "https://example.com", bing_connection_id: bound, bing_site_url: bound ? "https://example.com/" : null }],
    providers: { bing_webmaster: { connected: true, options: accounts.map(c => ({
      connection_id: c.id, connection_name: c.display_name, label: "https://example.com/", value: "https://example.com/", detail: "",
    })) } },
  } }));
  await page.route("**/api/integrations/property-bindings/example", r => {
    const body = r.request().postDataJSON();
    expect(body).toMatchObject({ field: "bing_site_url", value: "https://example.com/", connection_id: "second-bing" });
    bound = body.connection_id;
    return r.fulfill({ status: 204 });
  });
  await page.goto("/connections");
  const logins = page.getByRole("list", { name: "Bing Webmaster Tools connections" });
  await expect(logins.getByRole("listitem").first()).toContainText("Login ID unavailable");
  await expect(logins).not.toContainText("https://example.com/");
  await expect(page.getByRole("table")).toContainText("Not set");
  await page.getByRole("combobox", { name: "Bing site for example.com" }).click();
  await page.getByRole("option", { name: "example.com second-b", exact: true }).click();
  await expect.poll(() => bound).toBe("second-bing");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("dialog").getByText("Display name")).toHaveCount(0);
  await page.keyboard.press("Escape");
  const popup = context.waitForEvent("page");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  const tab = await popup;
  await expect(tab).toHaveURL("https://www.bing.com/webmasters/oauth/authorize");
  expect(await tab.evaluate(() => window.opener)).toBeNull();
  await expect(page).toHaveURL(/\/connections$/);
  await mockApp(tab);
  const closed = tab.waitForEvent("close");
  const refreshed = page.waitForRequest(req => req.url().endsWith("/api/integrations/connections"));
  await tab.goto(new URL("/connections?connected=bing_webmaster", page.url()).href, { waitUntil: "commit" });
  await Promise.all([closed, refreshed]);
  await expect(page.getByText("Connected bing webmaster.")).toBeVisible();
});

test("audit score header filters and sorts independently and recovers from no matches", async ({ page }) => {
  await mockApp(page, { role: "editor" });
  await page.route("**/api/brands/mockreal-id/seo/crawls?**", route => route.fulfill({ json: [
    { id: "crawl", finished_at: "2026-01-01T12:00:00Z", quality_scores: {} },
  ] }));
  await page.route("**/api/brands/mockreal-id/seo/crawls/crawl/pages?**", route => route.fulfill({ json: [
    { id: "first", path: "/first", url: "https://mockreal.com/first", seo_score: 50, findings: 1, response_time_ms: 100 },
    { id: "missing", path: "/missing", url: "https://mockreal.com/missing", seo_score: null, findings: 0, response_time_ms: null },
    { id: "second", path: "/second", url: "https://mockreal.com/second", seo_score: 95, findings: 0, response_time_ms: 9 },
  ] }));
  await page.goto("/brand/mockreal/seo/audit-and-pages/pages");
  const rows = page.locator("tbody tr");
  const score = page.getByRole("columnheader", { name: /^Score/ });
  await expect(rows).toHaveCount(3);
  const filter = await openColumnFilter(page, "Score");
  await filter.getByPlaceholder("Min score").fill("99");
  await expect(rows).toHaveCount(0);
  await expect(score).toHaveAttribute("aria-sort", "ascending");
  await filter.getByRole("button", { name: "Clear filter", exact: true }).click();
  await filter.getByRole("button", { name: "Close", exact: true }).click();
  await expect(rows).toHaveCount(3);
  await score.getByRole("button", { name: "Sort by Score" }).click();
  await expect(score).toHaveAttribute("aria-sort", "descending");
  const paths = rows.getByRole("link");
  await expect(paths).toHaveText(["/second", "/first", "/missing"]);
  const time = page.getByRole("columnheader", { name: /^Time/ });
  await expect(time.getByRole("button").first()).toHaveAccessibleName("Filter Time");
  await time.getByRole("button", { name: "Sort by Time" }).click();
  await expect(time).toHaveAttribute("aria-sort", "ascending");
  await expect(paths).toHaveText(["/second", "/first", "/missing"]);
  await time.getByRole("button", { name: "Sort by Time" }).click();
  await expect(paths).toHaveText(["/first", "/second", "/missing"]);
});

test("rankings filter position and change separately and can clear an empty engine", async ({ page }) => {
  await mockApp(page, { role: "editor" });
  const rank = { id: "query", text: "job interview", position: 3, url: null, change: null, serp_features: [] };
  let returnBing: () => void = () => {};
  const bingResponse = new Promise<void>(resolve => { returnBing = resolve; });
  await page.route("**/api/brands/mockreal-id/seo/domains/website-id/rankings*", async route => {
    const engine = new URL(route.request().url()).searchParams.get("provider_key");
    if (engine === "bing") await bingResponse;
    return route.fulfill({ json: engine === "bing" ? { available: false, providers: [] } : {
      available: true, provider: "google", providers: ["google", "bing"], observed_on: "2026-01-01",
      totals: { ranking: 1, checked: 1, absent: 0, top_10: 1, avg_position: 3 },
      keywords: [{ ...rank, engine: "google", is_new: true }, { ...rank, engine: "bing", lost: true, position: null }],
    } });
  });
  await page.goto("/brand/mockreal/seo/rankings");
  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  const position = await openColumnFilter(page, "Position");
  await expect(position.locator("option")).toHaveText(["All", "Ranking", "Absent", "Top 10"]);
  await position.getByRole("combobox").selectOption("top10");
  await expect(rows).toHaveCount(1);
  await position.getByRole("button", { name: "Close" }).click();
  const change = await openColumnFilter(page, "Change");
  await change.getByRole("combobox").selectOption("lost");
  await expect(rows).toHaveCount(0);
  await change.getByRole("combobox").selectOption("new");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("google");
  await change.getByRole("button", { name: "Clear filter" }).click();
  await change.getByRole("button", { name: "Close" }).click();
  await openColumnFilter(page, "Position");
  await position.getByRole("button", { name: "Clear filter" }).click();
  await position.getByRole("button", { name: "Close" }).click();
  const panel = await openColumnFilter(page, "Engine");
  await panel.getByRole("combobox", { name: "Search engine" }).selectOption("bing");
  await expect(page.getByRole("status", { name: "" }).filter({ hasText: "Loading rankings…" })).toBeVisible();
  await expect(panel.getByRole("combobox")).toBeFocused();
  await expect(rows).toHaveCount(0);
  returnBing();
  await expect(page.getByText("No rankings available for bing.")).toBeVisible();
  await panel.getByRole("button", { name: "Clear filter" }).click();
  await expect(rows).toHaveCount(2);
});

test("backlinks preserve search bookmarks and filter the linking page independently of anchor text", async ({ page }) => {
  await mockApp(page, { role: "editor" });
  const totals = { links: 1, referring_domains: 1, dofollow: 1, distinct_anchors: 1 };
  await page.route("**/api/brands/mockreal-id/seo/domains/website-id/backlinks", route => route.fulfill({
    json: { available: true, totals: { ...totals, gained: 0, lost: 0, backlinks: 1, dofollow_share: 1 } },
  }));
  let release: () => void = () => {};
  const matchingLinks = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/brands/mockreal-id/seo/domains/website-id/backlinks/links*", async route => {
    const search = new URL(route.request().url()).searchParams.get("q");
    if (search === "no-matches") await matchingLinks;
    await route.fulfill({ json: { available: true, totals, links: search === "no-matches" ? [] : [
      { referring_domain: "partner.example", url_from: "https://partner.example/story", page_title: "Partner story", anchor: "Newsletter", url_to: "https://mockreal.com/", dofollow: true },
    ] } });
  });
  await page.goto("/brand/mockreal/seo/backlinks/links?q=newsletter");
  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(1);
  const input = page.getByPlaceholder("Filter by domain, anchor or URL…");
  await expect(input).toHaveValue("newsletter");
  const panel = await openColumnFilter(page, "Linking page");
  const columnInput = panel.getByPlaceholder("Filter linking page…");
  await columnInput.fill("newsletter");
  await columnInput.press("Enter");
  await expect(rows).toHaveCount(0);
  await columnInput.fill("Partner story");
  await columnInput.press("Enter");
  await expect(rows).toHaveCount(1);
  await panel.getByRole("button", { name: "Clear filter" }).click();
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(page).toHaveURL(/\?q=newsletter$/);
  await input.fill("no-matches");
  await input.press("Enter");
  await expect(page.getByText("Loading matching links…")).toBeVisible();
  await expect(input).toBeFocused();
  await expect(rows).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Select all matching rows" })).toBeDisabled();
  release();
  await expect(page.getByText("Loading matching links…")).toHaveCount(0);
  await expect(page).toHaveURL(/\?q=no-matches$/);
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(rows).toHaveCount(1);
  await expect(page).toHaveURL(/\/backlinks\/links$/);
});

test("crawl history searches both dates in the bar and only the finish date in the Crawl column", async ({ page }) => {
  await mockApp(page, { role: "editor" });
  await page.route("**/api/brands/mockreal-id/seo/crawls?**", route => route.fulfill({ json: [{
    id: "overnight", started_at: "2026-03-02T23:59:00Z", finished_at: "2026-03-03T00:01:00Z",
    total_urls: 10, html_pages: 8, quality_scores: {}, findings_count: {},
  }] }));
  await page.goto("/brand/mockreal/seo/history");
  const rows = page.locator("tbody tr");
  const search = page.getByPlaceholder("Search crawl start or finish…");
  await search.fill("2026-03-02");
  await search.press("Enter");
  await expect(rows).toHaveCount(1);
  const crawl = await openColumnFilter(page, "Crawl");
  const finish = crawl.getByPlaceholder("Filter crawl…");
  await finish.fill("2026-03-02");
  await finish.press("Enter");
  await expect(rows).toHaveCount(0);
  await finish.fill("2026-03-03");
  await finish.press("Enter");
  await expect(rows).toHaveCount(1);
});
