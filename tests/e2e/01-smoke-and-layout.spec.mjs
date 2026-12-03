import { test, expect } from '@playwright/test';
import { APP_ROUTES, attachRuntimeGuards, assertLayoutInvariants } from './helpers.mjs';

test.describe('Smoke boot & layout invariants across all routes', () => {
  for (const { path, readySelector } of APP_ROUTES) {
    test(`loads ${path} cleanly with valid layout`, async ({ page, baseURL }) => {
      const guards = await attachRuntimeGuards(page, baseURL);

      const response = await page.goto(path, { waitUntil: 'load' });
      expect(response, `Expected response for ${path}`).not.toBeNull();
      expect(response.status(), `Expected 2xx status for ${path}`).toBeLessThan(400);

      await expect(page.locator(readySelector)).toBeVisible();
      // Let post-load scripts settle before measuring layout geometry.
      await page.waitForTimeout(350);

      await assertLayoutInvariants(page, path);
      guards.assertNoRuntimeErrors(path);
    });
  }

  test('navbar colour theme switcher updates data-bs-theme', async ({ page, baseURL }) => {
    const guards = await attachRuntimeGuards(page, baseURL);
    await page.goto('/operators', { waitUntil: 'load' });

    // On narrow screens the navbar is collapsed: open it as a phone user would.
    const menuToggle = page.locator('.navbar-toggler');
    if (await menuToggle.isVisible()) {
      await menuToggle.click();
      await expect(page.locator('#navbarMain')).toHaveClass(/\bshow\b/);
    }

    const html = page.locator('html');
    await page.locator('#themeMenuButton').click();
    await page.locator('[data-theme-choice="dark"]').click();
    await expect(html).toHaveAttribute('data-bs-theme', 'dark');

    await page.locator('#themeMenuButton').click();
    await page.locator('[data-theme-choice="light"]').click();
    await expect(html).toHaveAttribute('data-bs-theme', 'light');

    guards.assertNoRuntimeErrors('theme toggle');
  });
});
