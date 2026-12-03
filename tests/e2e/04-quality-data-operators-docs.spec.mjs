import { test, expect } from '@playwright/test';
import { attachRuntimeGuards } from './helpers.mjs';

test.describe('Quality dashboard, Data analytics/export, Operators, and Docs', () => {
  test('/quality renders Cytoscape Code Map and responds to level, colour-by, and search controls', async ({ page, baseURL }, testInfo) => {
    const guards = await attachRuntimeGuards(page, baseURL);

    await page.goto('/quality', { waitUntil: 'load' });
    await expect(page.locator('#qualityContent')).toBeVisible();
    await expect(page.locator('#qualityMap canvas').first()).toBeVisible({ timeout: 15_000 });

    // Switch map level (Modules -> Files -> Modules)
    const filesBtn = page.locator('.quality-segmented__option[data-level="files"]');
    await filesBtn.click();
    await expect(filesBtn).toHaveAttribute('aria-pressed', 'true');

    const modulesBtn = page.locator('.quality-segmented__option[data-level="modules"]');
    await modulesBtn.click();
    await expect(modulesBtn).toHaveAttribute('aria-pressed', 'true');

    // Switch Colour by
    const repositoryBtn = page.locator('#qualityColorBy .quality-segmented__option[data-color-by="repository"]');
    await repositoryBtn.click();
    await expect(repositoryBtn).toHaveAttribute('aria-pressed', 'true');

    if (testInfo.project.name.includes('mobile')) {
      // Mobile regression guard (Bug #1): segmented control fits inside card without overflowing horizontally
      const mobileFit = await page.evaluate(() => {
        const seg = document.getElementById('qualityColorBy');
        const ws = document.querySelector('.quality-workspace');
        if (!seg || !ws) return false;
        const segRight = seg.getBoundingClientRect().right;
        const wsRight = ws.getBoundingClientRect().right;
        return segRight <= wsRight + 1;
      });
      expect(mobileFit, '#qualityColorBy should fit inside .quality-workspace on mobile').toBe(true);
    } else {
      // Desktop search box shows suggestions
      const searchInput = page.locator('#qualitySearch');
      await searchInput.fill('map');
      await expect(page.locator('#qualitySearchResults')).toBeVisible();
    }

    guards.assertNoRuntimeErrors('/quality workflow');
  });

  test('/data/analytics section pill moves without 3D transform and /data/export toggles options', async ({ page, baseURL }) => {
    const guards = await attachRuntimeGuards(page, baseURL);

    await page.goto('/data/analytics', { waitUntil: 'load' });
    const unmatchedLink = page.locator('.stats-section-nav__link[href="#unmatched"]');
    await expect(unmatchedLink).toBeVisible();
    await unmatchedLink.click();
    await expect(unmatchedLink).toHaveClass(/is-active/);

    // iOS Safari regression guard (Bug #2): indicator must not use translate3d / matrix3d
    const indicatorTransform = await page.locator('.stats-section-nav__indicator')
      .evaluate((el) => getComputedStyle(el).transform);
    expect(indicatorTransform.startsWith('matrix3d')).toBe(false);

    // Export page dynamic radio options
    await page.goto('/data/export', { waitUntil: 'load' });
    await expect(page.locator('#unmatchedOptions')).toBeHidden();
    await page.locator('#categoryUnmatched').check();
    await expect(page.locator('#unmatchedOptions')).toBeVisible();

    guards.assertNoRuntimeErrors('/data workflow');
  });

  test('/operators info tooltip opens completely within the viewport', async ({ page, baseURL }) => {
    const guards = await attachRuntimeGuards(page, baseURL);

    await page.goto('/operators', { waitUntil: 'load' });
    await page.locator('.c-page-header .c-info-tip__button').click();

    const tooltip = page.locator('.c-page-header .c-info-tip__note');
    await expect(tooltip).toBeVisible();
    const box = await tooltip.boundingBox();
    const vw = page.viewportSize().width;
    expect(box, 'Tooltip bounding box should exist').not.toBeNull();
    expect(box.x, 'Tooltip must not bleed past left edge').toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, 'Tooltip must not bleed past right edge').toBeLessThanOrEqual(vw + 1);

    guards.assertNoRuntimeErrors('/operators tooltip');
  });

  test('/docs sidebar filter narrows navigation entries cleanly', async ({ page, baseURL }) => {
    const guards = await attachRuntimeGuards(page, baseURL);
    await page.goto('/docs', { waitUntil: 'load' });

    // On narrow screens the sidebar is an off-screen drawer: open it first.
    const drawerToggle = page.locator('#mobileSidebarToggle');
    if (await drawerToggle.isVisible()) {
      await drawerToggle.click();
      await expect(page.locator('#docsSidebar')).toHaveClass(/\bmobile-expanded\b/);
    }

    const filterInput = page.locator('#docsSidebarFilter');
    await expect(filterInput).toBeVisible();
    await expect(filterInput).toBeInViewport();
    await filterInput.fill('quality');
    await expect(page.locator('#docsFilterEmpty')).toBeHidden();

    await filterInput.fill('zzz-nonexistent-doc-query-xyz');
    await expect(page.locator('#docsFilterEmpty')).toBeVisible();

    guards.assertNoRuntimeErrors('/docs sidebar filter');
  });
});
