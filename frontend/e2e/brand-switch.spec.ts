import { expect, test, type Page } from "@playwright/test";

/** Switching brand is a change of subject, not of task: the screen you are on has to come with you. */
const brand = (slug: string, name: string) => ({
  id: `${slug}-id`, slug, name, brand_name: name, description: "", brand_aliases: [], settings: {},
  default_language: "en", default_country: "US", created_at: "2026-01-01T00:00:00Z", logo_version: null,
});
const brands = [brand("mockreal", "MockReal"), brand("audarai", "audarai")];

async function mockApp(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("growos-app", JSON.stringify({
      state: { token: "test-token", user: { id: "u", name: "Gary", email: "gary@example.com", role: "admin", is_active: true, must_change_password: false }, brandId: "mockreal-id", theme: "light" },
      version: 0,
    }));
  });
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, "");
    const data = path === "/meta" ? { auth_required: true }
      : path === "/brands" ? brands
      : path === "/auth/me" ? { id: "u", name: "Gary", email: "gary@example.com", role: "admin", is_active: true, must_change_password: false }
      : path.startsWith("/brands/") && path.endsWith("-id") ? brands[0]
      // The plan page reads named sections off an object; an empty list would crash it before the shell renders.
      : path.endsWith("/plan") ? { summary: {}, setup: [], business: [], strategy: [], fix: [], routine: [], members: [] }
      : path === "/tasks" ? {}
      : [];
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(data) });
  });
}

async function switchTo(page: Page, name: string) {
  await page.getByLabel("Current brand").selectOption({ label: name });
}

test("switching brand keeps the sub-page", async ({ page }) => {
  await mockApp(page);
  await page.goto("/brand/mockreal/seo/keywords");
  await expect(page.getByLabel("Current brand")).toBeVisible();
  await switchTo(page, "audarai");
  await expect(page).toHaveURL(/\/brand\/audarai\/seo\/keywords$/);
});

test("switching brand keeps a filter but drops a record id from the query", async ({ page }) => {
  await mockApp(page);
  await page.goto("/brand/mockreal/jobs?status=failed&job=11111111-2222-3333-4444-555555555555");
  await switchTo(page, "audarai");
  await expect(page).toHaveURL(/\/brand\/audarai\/jobs\?status=failed$/);
});

test("a record id in the path is left behind with the brand it belongs to", async ({ page }) => {
  await mockApp(page);
  await page.goto("/brand/mockreal/plan/11111111-2222-3333-4444-555555555555");
  await switchTo(page, "audarai");
  await expect(page).toHaveURL(/\/brand\/audarai\/plan$/);
});
