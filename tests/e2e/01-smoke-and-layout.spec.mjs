import { test, expect } from '@playwright/test';
import {
  APP_ROUTES,
  attachRuntimeGuards,
  assertLayoutInvariants,
  assertOpenOverlaysUnobstructed,
  withWorkflowTrace,
  workflowStep,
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

test.describe('W1: Smoke boot, layout invariants & universal overlay guard', () => {
  test('all 10 app routes boot cleanly with valid layout and unobstructed theme menu', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(90_000);
    const guards = await attachRuntimeGuards(page, baseURL);

    await withWorkflowTrace(page, testInfo, 'W1', 'Smoke, layout & overlay guard', async () => {
      for (let i = 0; i < APP_ROUTES.length; i += 1) {
        const { path, readySelector } = APP_ROUTES[i];
        const stepId = `W1.${i + 1}`;

        await workflowStep(page, 'W1', stepId, `Load ${path}, check layout & theme menu overlay`, async () => {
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

      await workflowStep(page, 'W1', 'W1.11', 'Switch colour theme dark -> light via navbar menu', async () => {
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
    });

    guards.assertNoRuntimeErrors('W1 smoke & layout');
  });
});
