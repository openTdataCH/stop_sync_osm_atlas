import { test, expect } from '@playwright/test';
import { attachRuntimeGuards } from './helpers.mjs';

test.describe('Main map (/): filters, permalinks, popups, and inline-handler seams', () => {
  test('restores problem filters from URL and removes every chip cleanly', async ({ page, baseURL }) => {
    const guards = await attachRuntimeGuards(page, baseURL);

    await page.goto('/?problem_type=distance&priority=1', { waitUntil: 'load' });
    await expect(page.locator('#map.leaflet-container')).toBeVisible();

    const removeLinks = page.locator('#activeFilters .remove-filter');
    await expect(removeLinks.first()).toBeVisible();
    const initialCount = await removeLinks.count();
    expect(initialCount).toBeGreaterThanOrEqual(2);

    while ((await removeLinks.count()) > 0) {
      const before = await removeLinks.count();
      await removeLinks.first().click();
      await expect(removeLinks).toHaveCount(before - 1);
    }

    await expect(page.locator('#activeFilters')).toContainText(/All entries/i);
    await expect(page).not.toHaveURL(/problem_type=distance/);
    await expect(page).not.toHaveURL(/priority=1/);
    guards.assertNoRuntimeErrors('main map filter chip round-trip');
  });

  test('toggles a problem type checkbox from the dropdown and clears it via chip', async ({ page, baseURL }) => {
    const guards = await attachRuntimeGuards(page, baseURL);

    await page.goto('/', { waitUntil: 'load' });
    await expect(page.locator('#map.leaflet-container')).toBeVisible();

    await page.locator('#problemsDropdown').click();
    const distanceBox = page.locator('#problemType-distance');
    await expect(distanceBox).toBeVisible();
    await distanceBox.check();

    const chipRemove = page.locator('#activeFilters .remove-filter').first();
    await expect(chipRemove).toBeVisible();
    await expect(page).toHaveURL(/problem_type=distance/);

    await chipRemove.click();
    await expect(distanceBox).not.toBeChecked();
    await expect(page).not.toHaveURL(/problem_type=distance/);
    guards.assertNoRuntimeErrors('main map dropdown filter toggle');
  });

  test('random stop button opens a popup and exercises popup interactive controls', async ({ page, baseURL }) => {
    const guards = await attachRuntimeGuards(page, baseURL);

    await page.goto('/', { waitUntil: 'load' });
    await expect(page.locator('#map.leaflet-container')).toBeVisible();

    // Exercises the inline onclick="focusOnRandomFilteredStop()" seam in index.html.
    await page.locator('#randomStopBtn').click();

    const popup = page.locator('.leaflet-popup-content');
    await expect(popup).toBeVisible({ timeout: 15_000 });
    await expect(popup).not.toBeEmpty();

    // Exercise inline popup handlers if present on the sampled stop (collapsible / matches / details).
    const showMatchesBtn = popup.getByRole('button', { name: /match/i }).first();
    if (await showMatchesBtn.isVisible().catch(() => false)) {
      await showMatchesBtn.click();
      const backBtn = popup.locator('.popup-view-back').first();
      await expect(backBtn).toBeVisible();
      await backBtn.click();
    }

    const detailTab = popup.locator('.popup-details-tab').first();
    if (await detailTab.isVisible().catch(() => false)) {
      await detailTab.click();
      await expect(detailTab).toHaveAttribute('aria-expanded', 'true');
    }

    const collapsibleToggle = popup.locator('[onclick*="toggleCollapsible"], .collapsible-header').first();
    if (await collapsibleToggle.isVisible().catch(() => false)) {
      await collapsibleToggle.click();
    }

    guards.assertNoRuntimeErrors('main map random stop & popup');
  });
});
