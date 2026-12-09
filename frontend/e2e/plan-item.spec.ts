import { expect, test } from "@playwright/test";

// Read-only check that every plan item's detail drawer renders. A single unexpected field shape used to throw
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
    await page.goto(`/brand/${brand.slug}/plan?status=all`);
    const rows = page.getByRole("table").locator("tbody tr");
    await expect(rows.first().or(page.getByText("No plan yet"))).toBeVisible();
    const count = await rows.count();
    for (let i = 0; i < count; i++) {
      await rows.nth(i).click();
      const drawer = page.getByRole("dialog");
      await expect(page).toHaveURL(/[?&]item=/);
      await expect(drawer.getByRole("button", { name: /Expand/ })).toBeVisible();
      await expect(page.getByText("This page hit an error")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(drawer).toHaveCount(0);
    }
  }
  expect(errors).toEqual([]);
});
