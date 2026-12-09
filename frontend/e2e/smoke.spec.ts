import { expect, test } from "@playwright/test";

// Read-only smoke test against a running stack; E2E_TOKEN can supply the system token.
test("entry pages and brand navigation load", async ({ page }) => {
  if (process.env.E2E_TOKEN) {
    await page.addInitScript((token) => {
      localStorage.setItem("growos-app", JSON.stringify({ state: { token, user: null, brandId: null, theme: "light" }, version: 0 }));
    }, process.env.E2E_TOKEN);
  }
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Brands", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Members", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Account", exact: true })).toBeVisible();
  const brands = page.getByRole("link", { name: /^Open / });
  if (await brands.count()) {
    await brands.first().click();
    await expect(page).toHaveURL(/\/brand\/[^/]+\/overview$/);
    await expect(page.getByRole("link", { name: "Growth Plan", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Back to brands" }).first().click();
    await expect(page).toHaveURL(/\/$/);
  } else {
    await expect(page.getByRole("button", { name: "Add brand" })).toBeVisible();
  }
});
