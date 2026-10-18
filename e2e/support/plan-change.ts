import { expect, type Page } from "@playwright/test";

/** The items of a live plan's "Change plan" menu, by test id. */
export type PlanChangeItem =
  | "plan-change-swap"
  | "plan-change-catch-up"
  | "plan-change-rewrite"
  | "plan-change-reset"
  | "plan-end-begin"
  | "plan-delete-begin";

/** Opens the live plan's one ⋯ in the page header, listing its changes. */
export async function openPlanChangeMenu(page: Page): Promise<void> {
  const menu = page.getByTestId("plan-change-menu");
  await expect(menu).toBeVisible({ timeout: 20_000 });
  await menu.click();
}

/** Opens one change to a live plan, which puts its flow in a sheet. */
export async function openPlanChange(page: Page, item: PlanChangeItem): Promise<void> {
  await openPlanChangeMenu(page);
  await page.getByTestId(item).click();
}
