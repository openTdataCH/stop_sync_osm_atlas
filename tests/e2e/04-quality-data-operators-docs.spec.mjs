import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import {
  SWISS_BBOX,
  attachRuntimeGuards,
  assertOpenOverlaysUnobstructed,
  publicOsmParam,
  traceHeaders,
  withWorkflowTrace,
  workflowStep,
} from './helpers.mjs';

const PROBLEM_TYPE_KEYS = [
  'attributes',
  'contradicts_route_matching',
  'distance',
  'duplicates',
  'unmatched',
  'disused',
  'identifier',
];

async function readDownloadBuffer(download) {
  const filePath = await download.path();
  expect(filePath, 'Expected Playwright download to persist a local file path').toBeTruthy();
  return readFileSync(filePath);
}

test.describe('W7–W11: Operators, Analytics, Exports, Docs & Quality dashboard', () => {
  test('W7: /operators coverage cards, info tooltip overlay guard & map deep-link', async ({
    page,
    baseURL,
  }, testInfo) => {
    const guards = await attachRuntimeGuards(page, baseURL);

    await withWorkflowTrace(page, testInfo, 'W7', 'Operators coverage', async () => {
      await workflowStep(page, 'W7', 'W7.1', 'Render /operators cards and verify unobstructed info tip', async () => {
        await page.goto('/operators', { waitUntil: 'load' });
        await expect(page.locator('.operators-page')).toBeVisible();
        await expect(page.locator('.operator-card').first()).toBeVisible();

        await page.locator('.c-page-header .c-info-tip__button').click();
        const tooltip = page.locator('.c-page-header .c-info-tip__note');
        await expect(tooltip).toBeVisible();
        // Let the opacity transition finish before running the universal overlay guard.
        await page.waitForTimeout(250);
        await assertOpenOverlaysUnobstructed(page, '/operators info tip');

        const box = await tooltip.boundingBox();
        const vw = page.viewportSize().width;
        expect(box, 'Tooltip bounding box should exist').not.toBeNull();
        expect(box.x, 'Tooltip must not bleed past left edge').toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, 'Tooltip must not bleed past right edge').toBeLessThanOrEqual(
          vw + 1,
        );
      });

      await workflowStep(page, 'W7', 'W7.2', 'Operator deep-link opens main map pre-filtered', async () => {
        const mapLink = page.locator('.operator-breakdown__map-link').first();
        if (await mapLink.isVisible().catch(() => false)) {
          const href = await mapLink.getAttribute('href');
          expect(href, 'Expected operator deep-link href').toMatch(/operator/);
          await mapLink.click();
          await expect(page.locator('#map.leaflet-container')).toBeVisible({ timeout: 15_000 });
          await expect(page).toHaveURL(/operator/);
        }
      });
    });

    guards.assertNoRuntimeErrors('W7 operators');
  });

  test('W8: /data/analytics scroll-spy, pipeline card, problem count parity & /api/lookup', async ({
    page,
    baseURL,
  }, testInfo) => {
    const guards = await attachRuntimeGuards(page, baseURL);

    await withWorkflowTrace(
      page,
      testInfo,
      'W8',
      'Analytics dashboard, pipeline card & lookup API',
      async () => {
        await workflowStep(page, 'W8', 'W8.1', 'Analytics pipeline card & non-3D scroll-spy indicator', async () => {
          await page.goto('/data/analytics', { waitUntil: 'load' });
          await expect(page.locator('#pipelineRunCard')).toBeVisible();
          await expect(page.locator('#analyticsPipelineTimeline')).toBeVisible();

          const unmatchedLink = page.locator('.stats-section-nav__link[href="#unmatched"]');
          await expect(unmatchedLink).toBeVisible();
          await unmatchedLink.click();
          await expect(unmatchedLink).toHaveClass(/is-active/);

          // iOS Safari regression guard: indicator must not use translate3d / matrix3d.
          const indicatorTransform = await page
            .locator('.stats-section-nav__indicator')
            .evaluate((el) => getComputedStyle(el).transform);
          expect(indicatorTransform.startsWith('matrix3d')).toBe(false);
        });

        await workflowStep(page, 'W8', 'W8.2', 'sum(/api/problems/stats) matches /problems total badge', async () => {
          const statsRes = await page.request.get('/api/problems/stats', {
            headers: traceHeaders('W8', 'W8.2'),
          });
          expect(statsRes.ok()).toBe(true);
          const stats = await statsRes.json();

          const typeSum = PROBLEM_TYPE_KEYS.reduce(
            (acc, key) => acc + Number(stats[key]?.all ?? 0),
            0,
          );
          const totalAll = Number(stats.all?.all ?? 0);
          expect(typeSum, 'Sum of individual problem type counts must equal stats.all.all').toBe(
            totalAll,
          );

          await page.goto('/problems', { waitUntil: 'load' });
          await expect(page.locator('#problemTypeDisplay')).not.toHaveText('Loading...', {
            timeout: 15_000,
          });

          await expect
            .poll(async () => {
              const raw = (await page.locator('#typeCountAll').textContent()) || '0';
              return Number.parseInt(raw.replace(/[^\d]/g, ''), 10);
            })
            .toBe(totalAll);
        });

        await workflowStep(page, 'W8', 'W8.3', '/api/lookup returns stop details & snapshot.attribution', async () => {
          const dataParams = new URLSearchParams({ ...SWISS_BBOX, limit: '20' });
          const dataRes = await page.request.get(`/api/data?${dataParams.toString()}`);
          expect(dataRes.ok()).toBe(true);
          const raw = await dataRes.json();
          const stops = Array.isArray(raw) ? raw : (raw.stops || []);
          const sample = stops.find((s) => s.sloid || s.osm_node_id);
          expect(sample, 'Expected at least one stop in /api/data').toBeTruthy();

          const lookupQuery = sample.sloid
            ? `sloid=${encodeURIComponent(sample.sloid)}`
            : `osm=${publicOsmParam(sample.osm_node_id)}`;
          const lookupRes = await page.request.get(`/api/lookup?${lookupQuery}`, {
            headers: traceHeaders('W8', 'W8.3'),
          });
          expect(lookupRes.ok()).toBe(true);
          const lookup = await lookupRes.json();

          expect(lookup.source_label).toBe('ATLAS');
          expect(lookup.count).toBeGreaterThanOrEqual(1);
          expect(lookup.results.length).toBe(lookup.count);
          expect(lookup.snapshot, 'Expected snapshot metadata in /api/lookup').toBeTruthy();
          expect(
            lookup.snapshot.attribution,
            'Expected snapshot.attribution in /api/lookup',
          ).toBeTruthy();
        });
      },
    );

    guards.assertNoRuntimeErrors('W8 analytics & lookup');
  });

  test('W9: async data exports (CSV, summary PDF & cancel flow)', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(90_000);
    const guards = await attachRuntimeGuards(page, baseURL);
    const isMobile = testInfo.project.name.includes('mobile');

    await withWorkflowTrace(page, testInfo, 'W9', 'Async data exports (CSV, PDF & cancel)', async () => {
      await workflowStep(page, 'W9', 'W9.1', 'Export form toggles dynamic category options', async () => {
        await page.goto('/data/export', { waitUntil: 'load' });
        await expect(page.locator('#unmatchedOptions')).toBeHidden();
        await page.locator('#categoryUnmatched').check();
        await expect(page.locator('#unmatchedOptions')).toBeVisible();
        await page.locator('#categoryProblems').check();
        await expect(page.locator('#problemsOptions')).toBeVisible();
        await page.locator('#categoryDistance').check();
        await expect(page.locator('#unmatchedOptions')).toBeHidden();
      });

      if (!isMobile) {
        await workflowStep(page, 'W9', 'W9.2', 'Async CSV export downloads valid non-empty CSV', async () => {
          await page.locator('#reportFormatModal').selectOption('csv');
          await page.locator('#limitUpTo').check();
          await page.locator('#reportLimitModal').fill('10');

          const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
          await page.locator('#reportForm button[type="submit"]').click();
          const download = await downloadPromise;

          const csvText = (await readDownloadBuffer(download)).toString('utf8');
          const lines = csvText.trim().split(/\r?\n/);
          expect(lines.length, 'CSV export should include header and rows').toBeGreaterThanOrEqual(1);
          expect(lines[0]).toContain(',');
          await expect(page.locator('#reportLoadingOverlay')).toBeHidden({ timeout: 10_000 });
        });

        await workflowStep(page, 'W9', 'W9.3', 'Summary PDF export downloads valid %PDF- document', async () => {
          await page.goto('/data/analytics', { waitUntil: 'load' });
          const summaryBtn = page.locator('#downloadStatsSummaryBtn');

          const downloadPromise = page.waitForEvent('download', { timeout: 45_000 });
          if (await summaryBtn.isVisible().catch(() => false)) {
            await summaryBtn.click();
          } else {
            await page.goto('/data/export', { waitUntil: 'load' });
            await page.locator('#reportFormatModal').selectOption('pdf');
            await page.locator('#limitUpTo').check();
            await page.locator('#reportLimitModal').fill('5');
            await page.locator('#reportForm button[type="submit"]').click();
          }

          const download = await downloadPromise;
          const bytes = await readDownloadBuffer(download);
          expect(bytes.subarray(0, 5).toString('ascii'), 'Downloaded file must be a PDF').toBe('%PDF-');
          await expect(page.locator('#reportLoadingOverlay')).toBeHidden({ timeout: 10_000 });
        });

        await workflowStep(page, 'W9', 'W9.4', 'Cancel export flow closes overlay & calls cancel endpoint', async () => {
          await page.goto('/data/export', { waitUntil: 'load' });
          await page.locator('#reportFormatModal').selectOption('pdf');
          await page.locator('#limitUpTo').check();
          await page.locator('#reportLimitModal').fill('25');

          const startPromise = page.waitForResponse(
            (r) => r.url().includes('/api/generate_report_async') && r.status() === 200,
          );
          await page.locator('#reportForm button[type="submit"]').click();
          const startRes = await startPromise;
          const { task_id: taskId } = await startRes.json();
          expect(taskId, 'Expected task_id from /api/generate_report_async').toBeTruthy();

          const cancelBtn = page.locator('#cancelReportBtn');
          if (await cancelBtn.isVisible().catch(() => false)) {
            await cancelBtn.click();
            await expect(page.locator('#reportLoadingOverlay')).toBeHidden({ timeout: 10_000 });
          }

          const cancelRes = await page.request.post(
            `/api/exports/${encodeURIComponent(taskId)}/cancel`,
            { headers: traceHeaders('W9', 'W9.4') },
          );
          expect(cancelRes.ok()).toBe(true);
          expect((await cancelRes.json()).status).toBe('cancelled');
        });
      }
    });

    guards.assertNoRuntimeErrors('W9 exports');
  });

  test('W10: /docs sidebar filter, partial navigation & single-page PDF export', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(90_000);
    const guards = await attachRuntimeGuards(page, baseURL);
    const isMobile = testInfo.project.name.includes('mobile');

    await withWorkflowTrace(page, testInfo, 'W10', 'Docs portal & single-page PDF', async () => {
      await workflowStep(page, 'W10', 'W10.1', 'Docs sidebar filter hit & empty state', async () => {
        await page.goto('/docs', { waitUntil: 'load' });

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

        await filterInput.fill('');
        await expect(page.locator('#docsFilterEmpty')).toBeHidden();

        const closeDrawer = page.locator('#closeMobileSidebar');
        if (await closeDrawer.isVisible().catch(() => false)) {
          await closeDrawer.click();
        }
      });

      await workflowStep(page, 'W10', 'W10.2', 'Partial page navigation updates slug and content', async () => {
        const docsRoot = page.locator('#docsPage');
        const initialSlug = await docsRoot.getAttribute('data-active-slug');
        const initialPath = new URL(page.url()).pathname;
        const nextLink = page.locator('#docs-next');
        if (await nextLink.isVisible().catch(() => false)) {
          await nextLink.click();
          await expect(docsRoot).not.toHaveAttribute('data-active-slug', initialSlug || '');
          await expect.poll(() => new URL(page.url()).pathname).not.toBe(initialPath);
          await expect(page.locator('#docs-content-html')).not.toBeEmpty();
        }
      });

      if (!isMobile) {
        await workflowStep(page, 'W10', 'W10.3', 'Single-page docs PDF export produces valid %PDF-', async () => {
          const pagePdfBtn = page.locator('#docs-page-header button[data-pdf-scope="page"]');
          await expect(pagePdfBtn).toBeVisible();
          await pagePdfBtn.click();

          const modal = page.locator('#docsPdfModal');
          await expect(modal).toBeVisible();
          await expect(modal.locator('input[name="scope"][value="page"]')).toBeChecked();

          const downloadPromise = page.waitForEvent('download', { timeout: 45_000 });
          await modal.locator('#docsPdfForm button[type="submit"]').click();
          const download = await downloadPromise;

          const bytes = await readDownloadBuffer(download);
          expect(bytes.subarray(0, 5).toString('ascii'), 'Docs PDF must start with %PDF-').toBe('%PDF-');
          await expect(page.locator('#reportLoadingOverlay')).toBeHidden({ timeout: 10_000 });
        });
      }
    });

    guards.assertNoRuntimeErrors('W10 docs portal');
  });

  test('W11: /quality Code Map & Data Flows controls, search combobox & mobile fit', async ({
    page,
    baseURL,
  }, testInfo) => {
    const guards = await attachRuntimeGuards(page, baseURL);

    await withWorkflowTrace(page, testInfo, 'W11', 'Quality & Data Flow dashboard', async () => {
      await workflowStep(page, 'W11', 'W11.1', 'Load /quality and inspect Data Flows / Code Map modes', async () => {
        await page.goto('/quality', { waitUntil: 'load' });
        await expect(page.locator('#qualityContent')).toBeVisible();
        await expect(page.locator('#qualityMap canvas').first()).toBeVisible({ timeout: 15_000 });

        // Handle Data Flows mode seamlessly when data_flows is populated in /api/quality.
        const dataFlowsBtn = page.getByRole('button', { name: /data flows/i });
        if (await dataFlowsBtn.isVisible().catch(() => false)) {
          await dataFlowsBtn.click();
          await expect(page.locator('#qualityMap canvas').first()).toBeVisible();
          const codeMapBtn = page.getByRole('button', { name: /code map/i });
          if (await codeMapBtn.isVisible().catch(() => false)) {
            await codeMapBtn.click();
          }
        }
      });

      await workflowStep(page, 'W11', 'W11.2', 'Exercise Modules | Files | Functions, colour-by & search', async () => {
        for (const level of ['files', 'symbols', 'modules']) {
          const btn = page.locator(`.quality-segmented__option[data-level="${level}"]`);
          await btn.click();
          await expect(btn).toHaveAttribute('aria-pressed', 'true');
        }

        for (const colorBy of ['coverage', 'repository', 'module']) {
          const btn = page.locator(
            `#qualityColorBy .quality-segmented__option[data-color-by="${colorBy}"]`,
          );
          await btn.click();
          await expect(btn).toHaveAttribute('aria-pressed', 'true');
        }

        if (testInfo.project.name.includes('mobile')) {
          const mobileFit = await page.evaluate(() => {
            const seg = document.getElementById('qualityColorBy');
            const ws = document.querySelector('.quality-workspace');
            if (!seg || !ws) return false;
            return seg.getBoundingClientRect().right <= ws.getBoundingClientRect().right + 1;
          });
          expect(mobileFit, '#qualityColorBy should fit inside .quality-workspace on mobile').toBe(
            true,
          );
        } else {
          const searchInput = page.locator('#qualitySearch');
          await searchInput.fill('map');
          await expect(page.locator('#qualitySearchResults')).toBeVisible();
          await assertOpenOverlaysUnobstructed(page, '/quality search results');
        }
      });
    });

    guards.assertNoRuntimeErrors('W11 quality dashboard');
  });
});
