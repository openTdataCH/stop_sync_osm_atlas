import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import {
  SWISS_BBOX,
  attachRuntimeGuards,
  assertOpenOverlaysUnobstructed,
  publicOsmParam,
  traceHeaders,
  withVerificationSweep,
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

test.describe('F6–F8 & SWEEP_QUALITY: Operators, Analytics/Exports, Docs & Quality dashboard', () => {
  test('F6: Filter operators & open their stops on Main Map', async ({
    page,
    baseURL,
  }, testInfo) => {
    const guards = await attachRuntimeGuards(page, baseURL);

    await withWorkflowTrace(
      page,
      testInfo,
      'F6',
      'Filter operators & jump to stops',
      async () => {
        await workflowStep(
          page,
          'F6',
          'F6.1',
          'Inspect /operators cards & unobstructed info tip',
          async () => {
            await page.goto('/operators', { waitUntil: 'load' });
            await expect(page.locator('.operators-page')).toBeVisible();
            await expect(page.locator('.operator-card').first()).toBeVisible();

            await page.locator('.c-page-header .c-info-tip__button').click();
            const tooltip = page.locator('.c-page-header .c-info-tip__note');
            await expect(tooltip).toBeVisible();
            await page.waitForTimeout(250);
            await assertOpenOverlaysUnobstructed(page, '/operators info tip');

            const box = await tooltip.boundingBox();
            const vw = page.viewportSize().width;
            expect(box, 'Tooltip bounding box should exist').not.toBeNull();
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(vw + 1);
          },
          {
            summary: 'Loads /operators coverage cards and verifies the info tooltip fits inside the viewport unobstructed.',
          },
        );

        await workflowStep(
          page,
          'F6',
          'F6.2',
          'Open an operator on the Main Map',
          async () => {
            const mapLink = page.locator('.operator-breakdown__map-link').first();
            if (await mapLink.isVisible().catch(() => false)) {
              const href = await mapLink.getAttribute('href');
              expect(href, 'Expected operator deep-link href').toMatch(/operator/);
              await mapLink.click();
              await expect(page.locator('#map.leaflet-container')).toBeVisible({ timeout: 15_000 });
              await expect(page).toHaveURL(/operator/);
            }
          },
          {
            summary: 'Follows an operator coverage link from /operators and verifies the Main Map opens pre-filtered to that operator.',
          },
        );
      },
      {
        summary: 'Reviews operator stop-matching coverage on /operators and deep-links an operator directly onto the filtered Main Map.',
        invariants: [
          'Info tooltips stay within viewport bounds on desktop and mobile',
          'Operator deep-links preserve the selected operator filter on /',
        ],
      },
    );

    guards.assertNoRuntimeErrors('F6 operators');
  });

  test('F7: Review analytics parity & export CSV / PDF reports', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(90_000);
    const guards = await attachRuntimeGuards(page, baseURL);
    const isMobile = testInfo.project.name.includes('mobile');

    await withWorkflowTrace(
      page,
      testInfo,
      'F7',
      'Review analytics & export a report',
      async () => {
        await workflowStep(
          page,
          'F7',
          'F7.1',
          'Verify /data/analytics pipeline card, scroll-spy & count parity',
          async () => {
            await page.goto('/data/analytics', { waitUntil: 'load' });
            await expect(page.locator('#pipelineRunCard')).toBeVisible();
            await expect(page.locator('#analyticsPipelineTimeline')).toBeVisible();

            const unmatchedLink = page.locator('.stats-section-nav__link[href="#unmatched"]');
            await expect(unmatchedLink).toBeVisible();
            await unmatchedLink.click();
            await expect(unmatchedLink).toHaveClass(/is-active/);

            const indicatorTransform = await page
              .locator('.stats-section-nav__indicator')
              .evaluate((el) => getComputedStyle(el).transform);
            expect(indicatorTransform.startsWith('matrix3d')).toBe(false);

            const statsRes = await page.request.get('/api/problems/stats', {
              headers: traceHeaders('F7', 'F7.1'),
            });
            expect(statsRes.ok()).toBe(true);
            const stats = await statsRes.json();
            const typeSum = PROBLEM_TYPE_KEYS.reduce(
              (acc, key) => acc + Number(stats[key]?.all ?? 0),
              0,
            );
            expect(typeSum).toBe(Number(stats.all?.all ?? 0));

            // Also verify public /api/lookup metadata contract.
            const dataParams = new URLSearchParams({ ...SWISS_BBOX, limit: '20' });
            const dataRes = await page.request.get(`/api/data?${dataParams.toString()}`);
            expect(dataRes.ok()).toBe(true);
            const raw = await dataRes.json();
            const stops = Array.isArray(raw) ? raw : (raw.stops || []);
            const sample = stops.find((s) => s.sloid || s.osm_node_id);
            expect(sample).toBeTruthy();
            const lookupQuery = sample.sloid
              ? `sloid=${encodeURIComponent(sample.sloid)}`
              : `osm=${publicOsmParam(sample.osm_node_id)}`;
            const lookupRes = await page.request.get(`/api/lookup?${lookupQuery}`, {
              headers: traceHeaders('F7', 'F7.1'),
            });
            expect(lookupRes.ok()).toBe(true);
            const lookup = await lookupRes.json();
            expect(lookup.source_label).toBe('ATLAS');
            expect(lookup.snapshot?.attribution).toBeTruthy();
          },
          {
            summary: 'Checks /data/analytics pipeline timeline, non-3D scroll-spy, problem count sum parity, and /api/lookup attribution.',
          },
        );

        await workflowStep(
          page,
          'F7',
          'F7.2',
          'Configure /data/export & download async CSV report',
          async () => {
            await page.goto('/data/export', { waitUntil: 'load' });
            await expect(page.locator('#unmatchedOptions')).toBeHidden();
            await page.locator('#categoryUnmatched').check();
            await expect(page.locator('#unmatchedOptions')).toBeVisible();
            await page.locator('#categoryProblems').check();
            await expect(page.locator('#problemsOptions')).toBeVisible();
            await page.locator('#categoryDistance').check();
            await expect(page.locator('#unmatchedOptions')).toBeHidden();

            if (!isMobile) {
              await page.locator('#reportFormatModal').selectOption('csv');
              await page.locator('#limitUpTo').check();
              await page.locator('#reportLimitModal').fill('10');

              const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
              await page.locator('#reportForm button[type="submit"]').click();
              const download = await downloadPromise;

              const csvText = (await readDownloadBuffer(download)).toString('utf8');
              const lines = csvText.trim().split(/\r?\n/);
              expect(lines.length).toBeGreaterThanOrEqual(1);
              expect(lines[0]).toContain(',');
              await expect(page.locator('#reportLoadingOverlay')).toBeHidden({ timeout: 10_000 });
            }
          },
          {
            summary: 'Toggles dynamic category options on /data/export, runs an async CSV export worker, and verifies a valid non-empty CSV downloads.',
          },
        );

        if (!isMobile) {
          await workflowStep(
            page,
            'F7',
            'F7.3',
            'Download summary PDF & verify export cancellation',
            async () => {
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
              expect(bytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
              await expect(page.locator('#reportLoadingOverlay')).toBeHidden({ timeout: 10_000 });

              // Exercise cancel endpoint on a new PDF task.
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
              expect(taskId).toBeTruthy();

              const cancelBtn = page.locator('#cancelReportBtn');
              if (await cancelBtn.isVisible().catch(() => false)) {
                await cancelBtn.click();
                await expect(page.locator('#reportLoadingOverlay')).toBeHidden({ timeout: 10_000 });
              }

              const cancelRes = await page.request.post(
                `/api/exports/${encodeURIComponent(taskId)}/cancel`,
                { headers: traceHeaders('F7', 'F7.3') },
              );
              expect(cancelRes.ok()).toBe(true);
              expect((await cancelRes.json()).status).toBe('cancelled');
            },
            {
              summary: 'Downloads a real WeasyPrint summary %PDF- report and confirms cancelling an async export task stops cleanly.',
            },
          );
        }
      },
      {
        summary: 'Verifies analytics & problem count parity on /data/analytics, then runs async CSV, summary PDF, and cancel flows on /data/export.',
        invariants: [
          'Sum of individual problem type counts equals total problem count',
          'Async CSV and PDF downloads produce valid non-empty files and close the progress overlay',
        ],
      },
    );

    guards.assertNoRuntimeErrors('F7 analytics & exports');
  });

  test('F8: Browse docs & export a single-page PDF', async ({ page, baseURL }, testInfo) => {
    test.setTimeout(90_000);
    const guards = await attachRuntimeGuards(page, baseURL);
    const isMobile = testInfo.project.name.includes('mobile');

    await withWorkflowTrace(
      page,
      testInfo,
      'F8',
      'Browse docs & export a page PDF',
      async () => {
        await workflowStep(
          page,
          'F8',
          'F8.1',
          'Filter /docs sidebar (hit & empty states)',
          async () => {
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
          },
          {
            summary: 'Filters the documentation sidebar for matching and empty queries and resets back to the full tree.',
          },
        );

        await workflowStep(
          page,
          'F8',
          'F8.2',
          'Navigate via partial SPA load',
          async () => {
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
          },
          {
            summary: 'Clicks Next to load the following manual chapter via X-Docs-Partial and confirms URL, slug dataset, and content update.',
          },
        );

        if (!isMobile) {
          await workflowStep(
            page,
            'F8',
            'F8.3',
            'Export single-page documentation PDF',
            async () => {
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
              expect(bytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
              await expect(page.locator('#reportLoadingOverlay')).toBeHidden({ timeout: 10_000 });
            },
            {
              summary: 'Opens the Docs PDF modal scoped to the active page and verifies a valid %PDF- file downloads.',
            },
          );
        }
      },
      {
        summary: 'Filters the documentation sidebar, navigates chapters via SPA partial loading, and exports a single-page PDF.',
        invariants: [
          'Partial SPA navigation keeps URL pathname and #docsPage data-active-slug in sync',
          'Single-page PDF export starts with valid %PDF- bytes',
        ],
      },
    );

    guards.assertNoRuntimeErrors('F8 docs portal');
  });

  test('SWEEP_QUALITY: /quality Data Flows storyboard, Code Map controls & mobile fit', async ({
    page,
    baseURL,
  }, testInfo) => {
    const guards = await attachRuntimeGuards(page, baseURL);

    await withVerificationSweep(
      page,
      testInfo,
      'SWEEP_QUALITY',
      'Quality dashboard interactive sweep',
      async ({ recordCases }) => {
        await page.goto('/quality', { waitUntil: 'load' });
        await expect(page.locator('#qualityContent')).toBeVisible();

        // Exercise Data Flows Overview board, Sequential Full flow & Step-by-step diagram if populated.
        const dataFlowsBtn = page.getByRole('button', { name: /data flows/i });
        if (await dataFlowsBtn.isVisible().catch(() => false)) {
          await dataFlowsBtn.click();
          const firstStory = page.locator('.quality-flow-item[data-flow-workflow]').first();
          if (await firstStory.isVisible().catch(() => false)) {
            await expect(page.locator('#qualityFlowBoard')).toBeVisible({ timeout: 15_000 });
            await firstStory.click();
            await expect(page.locator('#qualityFlowStageHeader')).toBeVisible();
            await expect(page.locator('#qualityFlowTimeline')).toBeVisible();
            const stepModeBtn = page.locator('[data-flow-display="step"]');
            if (await stepModeBtn.isVisible().catch(() => false)) {
              await stepModeBtn.click();
              await expect(page.locator('#qualityMap canvas').first()).toBeVisible({ timeout: 15_000 });
              const nextStepBtn = page.locator('[data-flow-step-dir="next"]');
              if (await nextStepBtn.isEnabled().catch(() => false)) {
                await nextStepBtn.click();
              }
            }
          }
          const codeMapBtn = page.getByRole('button', { name: /code map/i });
          if (await codeMapBtn.isVisible().catch(() => false)) {
            await codeMapBtn.click();
          }
        }

        await expect(page.locator('#qualityMap canvas').first()).toBeVisible({ timeout: 15_000 });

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
          expect(mobileFit).toBe(true);
        } else {
          const searchInput = page.locator('#qualitySearch');
          await searchInput.fill('map');
          await expect(page.locator('#qualitySearchResults')).toBeVisible();
          await assertOpenOverlaysUnobstructed(page, '/quality search results');
        }

        recordCases(3);
      },
      {
        summary: 'Verifies /quality Data Flows storyboard controls, Code Map levels/encodings, search combobox, and mobile fit.',
      },
    );

    guards.assertNoRuntimeErrors('SWEEP_QUALITY');
  });
});
