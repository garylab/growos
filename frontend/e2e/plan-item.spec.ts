import { expect, test } from "@playwright/test";

// Read-only check that every plan item's detail pane renders. A single unexpected field shape used to throw
// during render, and with no error boundary that blanked the whole app — see Suggestions() in pages/Plan.tsx.
test("every plan item opens without a render error", async ({ page, request }) => {
  const token = process.env.E2E_TOKEN;
  if (!token) test.skip(true, "needs E2E_TOKEN");
  await page.addInitScript((t) => {
    localStorage.setItem("growos-app", JSON.stringify({ state: { token: t, user: null, brandId: null, theme: "light" }, version: 0 }));
  }, token);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  const brands = await (await request.get("/api/brands", { headers: { "X-Auth-Token": token! } })).json();
  if (!brands.length) test.skip(true, "no brands in this stack");

  for (const brand of brands) {
    await page.goto(`/brand/${brand.slug}/plan`);
    const rows = page.locator("tbody tr");
    await expect(rows.first().or(page.getByText("No plan yet"))).toBeVisible();
    if (!(await rows.count())) continue;
    await rows.first().click();
    // The list collapses into the left column; walking it keeps every item one click away.
    const cards = page.locator("div.w-80 > button");
    const count = await cards.count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      await cards.nth(i).click();
      await expect(page).toHaveURL(/\?item=/);
      await expect(page.getByRole("button", { name: /Expand/ })).toBeVisible();
      await expect(page.getByText("This page hit an error")).toHaveCount(0);
    }
  }
  expect(errors).toEqual([]);
});
