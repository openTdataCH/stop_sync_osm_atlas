import { test, expect } from '@playwright/test';
import { attachRuntimeGuards } from './helpers.mjs';

test.describe('Problems & Routes workflows', () => {
  test('/problems loads an active problem and responds to priority and type filters', async ({ page, baseURL }) => {
    const guards = await attachRuntimeGuards(page, baseURL);

    await page.goto('/problems', { waitUntil: 'load' });
    await expect(page.locator('#problemMap.leaflet-container')).toBeVisible();
    await expect(page.locator('#problemTypeDisplay')).not.toHaveText('Loading...', { timeout: 15_000 });

    // Filter by Priority 1
    await page.locator('#priorityDropdownProblems').click();
    await page.locator('#priorityFilterProblems .priority-option[data-priority="1"]').click();
    await expect(page).toHaveURL(/priority=1/);

    // Filter by Problem Type: uncheck Distance from All (expands to explicit problem_type list)
    await page.locator('#typeFilterButtonProblems').click();
    await page.locator('#filterProblemTypeDistance').uncheck();
    await expect(page).toHaveURL(/problem_type=/);
    await expect(page).not.toHaveURL(/distance/);

    // Re-check Distance to collapse back to All
    await page.locator('#filterProblemTypeDistance').check();
    await expect(page).not.toHaveURL(/problem_type=/);

    // Area filter modal opens and closes cleanly
    await page.locator('#areaFilterButton').click();
    await expect(page.locator('#areaModal')).toBeVisible();
    await page.locator('#areaModal .btn-close').click();
    await expect(page.locator('#areaModal')).toBeHidden();

    guards.assertNoRuntimeErrors('/problems workflow');
  });

  test('/routes renders route cards, expands variant comparison + map, and switches tabs', async ({ page, baseURL }) => {
    const guards = await attachRuntimeGuards(page, baseURL);

    await page.goto('/routes', { waitUntil: 'load' });
    await expect(page.locator('.routes-page')).toBeVisible();

    // Expand the first route variant panel to trigger routes-comparison.js + routes.js Leaflet map init.
    const firstPanelSummary = page.locator('.route-card__panel > summary').first();
    if (await firstPanelSummary.isVisible().catch(() => false)) {
      await firstPanelSummary.click();
      const firstMap = page.locator('.route-card__map.leaflet-container').first();
      await expect(firstMap).toBeVisible({ timeout: 15_000 });
    }

    // Navigate to the GTFS stop_id <-> SLOID map tab and verify map mounts
    const sloidTab = page.locator('.c-page-tabs__tab', { hasText: /SLOID/i });
    if (await sloidTab.isVisible().catch(() => false)) {
      await sloidTab.click();
      await expect(page).toHaveURL(/\/routes\/gtfs-stop-id-sloid/);
      await expect(page.locator('#routesGtfsStopIdSloidMap.leaflet-container')).toBeVisible();
    }

    guards.assertNoRuntimeErrors('/routes workflow');
  });
});
