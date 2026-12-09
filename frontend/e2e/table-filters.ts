import type { Page } from "@playwright/test";

export async function openColumnFilter(page: Page, column: string) {
  const name = `Filter ${column}`;
  await page.getByRole("columnheader").getByRole("button", { name, exact: true }).click();
  return page.getByRole("dialog", { name, exact: true });
}

export async function chooseColumnOption(page: Page, column: string, label: string) {
  const panel = await openColumnFilter(page, column);
  await panel.getByRole("combobox").selectOption({ label });
  await panel.getByRole("button", { name: "Close", exact: true }).click();
}
