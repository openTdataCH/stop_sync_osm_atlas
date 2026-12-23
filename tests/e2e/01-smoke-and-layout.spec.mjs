import { test, expect } from '@playwright/test';
import {
  APP_ROUTES,
  attachRuntimeGuards,
  assertLayoutInvariants,
  assertOpenOverlaysUnobstructed,
  withVerificationSweep,
} from './helpers.mjs';

async function ensureNavbarOpen(page) {
  const menuToggle = page.locator('.navbar-toggler');
  if (await menuToggle.isVisible()) {
    const navbarMain = page.locator('#navbarMain');
    if (!(await navbarMain.evaluate((el) => el.classList.contains('show')))) {
      await menuToggle.click();
      await expect(navbarMain).toHaveClass(/\bshow\b/);
    }
    return true;
  }
  return false;
}

test.describe('SWEEP_SMOKE: All-routes layout invariants & overlay guard', () => {
  test('SWEEP_SMOKE: all 10 app routes boot cleanly with valid layout and unobstructed theme menu', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(90_000);
    const guards = await attachRuntimeGuards(page, baseURL);

    await withVerificationSweep(
      page,
      testInfo,
      'SWEEP_SMOKE',
      'All 10 routes layout & overlay sweep',
      async ({ recordCases }) => {
        for (const { path, readySelector } of APP_ROUTES) {
          await test.step(`Verify layout & theme menu on ${path}`, async () => {
            const response = await page.goto(path, { waitUntil: 'load' });
            expect(response, `Expected response for ${path}`).not.toBeNull();
            expect(response.status(), `Expected 2xx/3xx status for ${path}`).toBeLessThan(400);

            await expect(page.locator(readySelector)).toBeVisible({ timeout: 15_000 });
            await page.waitForTimeout(250);
            await assertLayoutInvariants(page, path);

            const isMobile = await ensureNavbarOpen(page);
            if (!isMobile) {
              // Engage sticky sub-headers and page tabs before opening the navbar dropdown.
              await page.evaluate(() => window.scrollTo(0, 300));
              await page.waitForTimeout(150);
            }

            await page.locator('#themeMenuButton').click();
            const menu = page.locator('.navbar-theme__menu');
            await expect(menu).toBeVisible();
            await assertOpenOverlaysUnobstructed(page, `${path} theme menu`);

            await page.keyboard.press('Escape');
            await expect(menu).toBeHidden();
          });
        }

        await test.step('Switch colour theme dark -> light via navbar menu', async () => {
          await page.goto('/operators', { waitUntil: 'load' });
          await ensureNavbarOpen(page);

          const html = page.locator('html');
          await page.locator('#themeMenuButton').click();
          await assertOpenOverlaysUnobstructed(page, 'theme dark switch');
          await page.locator('[data-theme-choice="dark"]').click();
          await expect(html).toHaveAttribute('data-bs-theme', 'dark');

          await page.locator('#themeMenuButton').click();
          await assertOpenOverlaysUnobstructed(page, 'theme light switch');
          await page.locator('[data-theme-choice="light"]').click();
          await expect(html).toHaveAttribute('data-bs-theme', 'light');
        });

        recordCases(APP_ROUTES.length);
      },
      {
        summary: 'Loads all 10 routes on desktop and mobile, checks zero overflow/clipping, and verifies the theme dropdown is never occluded.',
      },
    );

    guards.assertNoRuntimeErrors('SWEEP_SMOKE');
  });
});
