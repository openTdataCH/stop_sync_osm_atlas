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

    // The E2E dataset holds routes, so a route card must be there.
    await expect(page.locator('.route-card').first()).toBeVisible();

    // Expand the first route variant panel to trigger routes-comparison.js + routes.js Leaflet map init.
    const firstPanelSummary = page.locator('.route-card__panel > summary').first();
    await expect(firstPanelSummary).toBeVisible();
    await firstPanelSummary.click();
    await expect(page.locator('.route-card__map.leaflet-container').first()).toBeVisible({ timeout: 15_000 });

    // The dataset declares gtfs_identity, so the GTFS stop_id <-> SLOID tab must be there and mount its map.
    const sloidTab = page.locator('.c-page-tabs__tab', { hasText: /SLOID/i });
    await expect(sloidTab).toBeVisible();
    await sloidTab.click();
    await expect(page).toHaveURL(/\/routes\/gtfs-stop-id-sloid/);
    await expect(page.locator('#routesGtfsStopIdSloidMap.leaflet-container')).toBeVisible();

    guards.assertNoRuntimeErrors('/routes workflow');
  });
});
