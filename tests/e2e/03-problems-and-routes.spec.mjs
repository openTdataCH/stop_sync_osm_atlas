import { test, expect } from '@playwright/test';
import {
  SWISS_BBOX,
  attachRuntimeGuards,
  assertOpenOverlaysUnobstructed,
  assertPopupMatchesLookup,
  clickInViewportMarker,
  fetchLookup,
  publicOsmParam,
  readOpenPopup,
  sampleDeterministic,
  storedOsmId,
  withVerificationSweep,
  withWorkflowTrace,
  workflowStep,
} from './helpers.mjs';

async function waitForPopupMatchingUrl(page, scopeSelector = '#problemMap .leaflet-popup-content') {
  await expect
    .poll(
      async () => {
        const params = new URL(page.url()).searchParams;
        const urlSloid = params.get('sloid');
        const urlOsm = params.get('osm');
        if (!urlSloid && !urlOsm) return false;
        const expectedNode = urlOsm ? storedOsmId(urlOsm) : null;
        return page.locator(scopeSelector).evaluateAll(
          (roots, expected) =>
            roots.some((root) => {
              const text = (root.textContent || '').trim();
              if (!text || /^Loading\b/i.test(text)) return false;
              const initialView = root.querySelector('.popup-initial-view');
              const view =
                initialView && getComputedStyle(initialView).display !== 'none'
                  ? initialView
                  : root;
              const rows = {};
              for (const tr of view.querySelectorAll('table.popup-table tr')) {
                const th = tr.querySelector('th');
                const tds = Array.from(tr.querySelectorAll('td'));
                if (th && tds.length > 0) {
                  rows[th.textContent.replace(/:$/, '').trim()] = tds
                    .map((td) => td.textContent.trim())
                    .join(' | ');
                } else if (tds.length >= 2) {
                  rows[tds[0].textContent.replace(/:$/, '').trim()] = tds[1].textContent.trim();
                }
              }
              if (expected.nodeId && rows['Node ID'] === expected.nodeId) return true;
              if (expected.sloid && rows.SLOID === expected.sloid) return true;
              return false;
            }),
          { sloid: urlSloid, nodeId: expectedNode },
        );
      },
      { timeout: 15_000, message: 'Timed out waiting for /problems popup to sync with URL focus stop' },
    )
    .toBe(true);
}

test.describe('F3, F4, F5 & SWEEP_PROBLEMS: Problems triage, Route browser & GTFS-SLOID map', () => {
  test('F3: Triage a problem & cross-check parity on Main Map', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(75_000);
    const guards = await attachRuntimeGuards(page, baseURL);

    let problemPopup = null;
    let stopParam = '';
    let isOsm = false;

    await withWorkflowTrace(
      page,
      testInfo,
      'F3',
      'Triage a problem & verify Main Map parity',
      async () => {
        await workflowStep(
          page,
          'F3',
          'F3.1',
          'Open /problems and inspect the first problem + map popup',
          async () => {
            await page.goto('/problems', { waitUntil: 'load' });
            await expect(page.locator('#problemMap.leaflet-container')).toBeVisible();
            await expect(page.locator('#problemTypeDisplay')).not.toHaveText('Loading...', {
              timeout: 15_000,
            });
            await expect(page.locator('#actionButtonsContent .issue-container').first()).toBeVisible();
            await waitForPopupMatchingUrl(page);
          },
          {
            summary: 'Loads /problems, renders the problem card and focused map popup, and verifies the popup matches the URL focus stop.',
          },
        );

        await workflowStep(
          page,
          'F3',
          'F3.2',
          'Filter problems & step Next / Prev keeping URL and popup in sync',
          async () => {
            await page.locator('#priorityDropdownProblems').click();
            await assertOpenOverlaysUnobstructed(page, '/problems priority dropdown');
            await page.locator('#priorityFilterProblems .priority-option[data-priority="1"]').click();
            await expect(page).toHaveURL(/priority=1/);
            await page.locator('#priorityFilterProblems .priority-option[data-priority="all"]').click();
            await expect(page).not.toHaveURL(/priority=1/);
            await page.keyboard.press('Escape');

            await page.locator('#typeFilterButtonProblems').click();
            await assertOpenOverlaysUnobstructed(page, '/problems type dropdown');
            await page.locator('#filterProblemTypeDistance').uncheck();
            await expect(page).toHaveURL(/problem_type=/);
            await page.locator('#filterProblemTypeDistance').check();
            await expect(page).not.toHaveURL(/problem_type=/);
            await page.keyboard.press('Escape');

            await page.locator('#areaFilterButton').click();
            await expect(page.locator('#areaModal')).toBeVisible();
            await page.locator('#areaModal .btn-close').click();
            await expect(page.locator('#areaModal')).toBeHidden();

            const entry1Display = (await page.locator('#problemTypeDisplay').textContent())?.trim() || '';
            const entry1Url = page.url();
            await waitForPopupMatchingUrl(page);

            const nextBtn = page.locator('#nextProblemBtn');
            if (await nextBtn.isEnabled()) {
              await nextBtn.click();
              await expect(page.locator('#problemTypeDisplay')).not.toHaveText(entry1Display, {
                timeout: 10_000,
              });
              await expect.poll(() => page.url(), { timeout: 10_000 }).not.toBe(entry1Url);
              await waitForPopupMatchingUrl(page);

              await page.locator('#prevProblemBtn').click();
              await expect(page.locator('#problemTypeDisplay')).toHaveText(entry1Display, {
                timeout: 10_000,
              });
              await waitForPopupMatchingUrl(page);
            }

            problemPopup = await readOpenPopup(page, '#problemMap .leaflet-popup-content');
            isOsm = Boolean(problemPopup.rows['Node ID']);
            stopParam = isOsm
              ? `osm=${publicOsmParam(problemPopup.rows['Node ID'])}`
              : `sloid=${encodeURIComponent(problemPopup.rows.SLOID)}`;
            expect(stopParam).toBeTruthy();
          },
          {
            summary: 'Exercises priority, type, and area filters, steps Next and Prev, and confirms the URL, problem card, and map popup stay synchronized.',
          },
        );

        await workflowStep(
          page,
          'F3',
          'F3.3',
          'Open the same stop on Main Map & verify identical popup',
          async () => {
            const lookupData = await fetchLookup(page.request, stopParam);
            const viewType = isOsm ? 'osm' : 'atlas';
            assertPopupMatchesLookup(problemPopup, lookupData, viewType, '/problems parity');

            await page.goto(`/?${stopParam}`, { waitUntil: 'load' });
            const mainPopup = await readOpenPopup(page, '#map .leaflet-popup-content');
            assertPopupMatchesLookup(mainPopup, lookupData, viewType, '/ main-map parity');

            if (isOsm) {
              expect(mainPopup.rows['Node ID']).toBe(problemPopup.rows['Node ID']);
            } else {
              expect(mainPopup.rows.SLOID).toBe(problemPopup.rows.SLOID);
            }
            expect(mainPopup.rows.Name).toBe(problemPopup.rows.Name);
            expect(mainPopup.rows.Coord).toBe(problemPopup.rows.Coord);
            expect(mainPopup.osmTagsCount).toBe(problemPopup.osmTagsCount);
            expect(mainPopup.seeMatchesCount).toBe(problemPopup.seeMatchesCount);
          },
          {
            summary: 'Opens the exact same stop on / Main Map and asserts identical Name, Coord, SLOID/Node ID, OSM tag count, and match count.',
          },
        );
      },
      {
        summary: 'Checks that a stop triaged on /problems shows identical attributes, coordinates, OSM tags, and matches when opened on the Main Map.',
        invariants: [
          'Next/Prev navigation keeps URL focus, card heading, and map popup synchronized',
          'Cross-view parity: /problems popup and / Main Map popup render identical stop data',
        ],
      },
    );

    guards.assertNoRuntimeErrors('F3 problems workflow');
  });

  test('SWEEP_PROBLEMS: randomized multi-problem cross-view parity sweep', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(75_000);
    const guards = await attachRuntimeGuards(page, baseURL);

    await withVerificationSweep(
      page,
      testInfo,
      'SWEEP_PROBLEMS',
      'Randomized problems parity sweep',
      async ({ recordCases }) => {
        const listRes = await page.request.get('/api/problems?limit=100');
        expect(listRes.ok()).toBe(true);
        const listBody = await listRes.json();
        const problems = Array.isArray(listBody.problems) ? listBody.problems : [];

        // Pick one representative per distinct problem type (up to 4) using deterministic sampling.
        const byType = new Map();
        for (const p of problems) {
          if (!p.problem || (!p.osm_node_id && !p.sloid)) continue;
          if (!byType.has(p.problem)) byType.set(p.problem, []);
          byType.get(p.problem).push(p);
        }
        const candidates = [];
        for (const [, bucket] of byType.entries()) {
          const picked = sampleDeterministic(bucket, 1, 404)[0];
          if (picked) candidates.push(picked);
        }
        const chosen = sampleDeterministic(candidates, 4, 505);

        for (const target of chosen) {
          const param = target.osm_node_id
            ? `osm=${publicOsmParam(target.osm_node_id)}`
            : `sloid=${encodeURIComponent(target.sloid)}`;
          await page.goto(`/problems?${param}`, { waitUntil: 'load' });
          await expect(page.locator('#problemTypeDisplay')).not.toHaveText('Loading...', {
            timeout: 15_000,
          });
          await waitForPopupMatchingUrl(page);
          const pPopup = await readOpenPopup(page, '#problemMap .leaflet-popup-content');
          const pIsOsm = Boolean(pPopup.rows['Node ID']);
          const pParam = pIsOsm
            ? `osm=${publicOsmParam(pPopup.rows['Node ID'])}`
            : `sloid=${encodeURIComponent(pPopup.rows.SLOID)}`;
          const lookupData = await fetchLookup(page.request, pParam);
          const viewType = pIsOsm ? 'osm' : 'atlas';
          assertPopupMatchesLookup(pPopup, lookupData, viewType, `sweep /problems ${target.problem}`);
          if (pIsOsm && lookupData.results[0]?.osm?.tags?.['ref:sloid']) {
            expect(pPopup.rows.SLOID).toBe(String(lookupData.results[0].osm.tags['ref:sloid']));
          }

          await page.goto(`/?${pParam}`, { waitUntil: 'load' });
          const mPopup = await readOpenPopup(page, '#map .leaflet-popup-content');
          expect(mPopup.rows.Name).toBe(pPopup.rows.Name);
          expect(mPopup.osmTagsCount).toBe(pPopup.osmTagsCount);
        }

        recordCases(chosen.length);
      },
      {
        backsWorkflow: 'F3',
        summary: 'Samples up to 4 distinct problem types and verifies /problems popup, /api/lookup, ref:sloid tags, and / Main Map parity.',
      },
    );

    guards.assertNoRuntimeErrors('SWEEP_PROBLEMS');
  });

  test('F4: Compare a route & jump to a stop on Main Map', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(75_000);
    const guards = await attachRuntimeGuards(page, baseURL);

    let routePopup = null;
    let routeViewType = 'atlas';
    let routeLookup = null;

    await withWorkflowTrace(
      page,
      testInfo,
      'F4',
      'Compare a route & jump to Main Map',
      async () => {
        await workflowStep(
          page,
          'F4',
          'F4.1',
          'Filter /routes by match status, operator & search',
          async () => {
            await page.goto('/routes', { waitUntil: 'load' });
            await expect(page.locator('.routes-page')).toBeVisible();
            await expect(page.locator('.route-card').first()).toBeVisible();

            await page.locator('#matchedDropdown').click();
            await assertOpenOverlaysUnobstructed(page, '/routes status dropdown');
            await Promise.all([
              page.waitForURL(/matched=matched/),
              page.locator('#matchedOnly').check(),
            ]);

            await page.locator('#routesAtlasDropdown').click();
            await assertOpenOverlaysUnobstructed(page, '/routes ATLAS operator dropdown');
            await page.keyboard.press('Escape');

            const searchInput = page.locator('#routesSearchInput');
            await searchInput.fill('1');
            await Promise.all([
              page.waitForURL(/[?&]q=1/),
              searchInput.press('Enter'),
            ]);
          },
          {
            summary: 'Filters /routes to matched routes, checks dropdown overlay clearance, and filters by line number.',
          },
        );

        await workflowStep(
          page,
          'F4',
          'F4.2',
          'Expand route variant map & open a stop popup',
          async () => {
            await page.goto('/routes', { waitUntil: 'load' });
            await expect(page.locator('.route-card').first()).toBeVisible();

            const panel = page.locator('.route-card__panel--map').first();
            await expect(panel).toBeVisible();
            await panel.locator('> summary').click();

            const routeMap = panel.locator('.route-card__map.leaflet-container');
            await expect(routeMap).toBeVisible({ timeout: 15_000 });

            const firstRow = panel.locator('.comparison-row').first();
            if (await firstRow.isVisible().catch(() => false)) {
              await firstRow.click();
              await page.waitForTimeout(250);
            }

            await routeMap.scrollIntoViewIfNeeded();
            const markers = routeMap.locator('.leaflet-marker-icon.custom-div-icon');
            const zoomIn = routeMap.locator('.leaflet-control-zoom-in');
            for (let clicks = 0; clicks < 7; clicks += 1) {
              if ((await markers.count()) > 0) break;
              if (await zoomIn.isVisible().catch(() => false)) {
                await zoomIn.click();
                await page.waitForTimeout(200);
              }
            }
            if (await firstRow.isVisible().catch(() => false)) {
              await firstRow.click();
              await page.waitForTimeout(250);
            }

            await clickInViewportMarker(page, routeMap, markers, 15_000);
            routePopup = await readOpenPopup(page, '.route-card__map .leaflet-popup-content');
            routeViewType = routePopup.rows['Node ID'] ? 'osm' : 'atlas';
            const stopParam =
              routeViewType === 'osm'
                ? `osm=${publicOsmParam(routePopup.rows['Node ID'])}`
                : `sloid=${encodeURIComponent(routePopup.rows.SLOID)}`;
            routeLookup = await fetchLookup(page.request, stopParam);
            assertPopupMatchesLookup(routePopup, routeLookup, routeViewType, '/routes marker popup');
          },
          {
            summary: 'Opens the route comparison map, zooms to labeled stop markers, clicks a stop, and verifies its popup against /api/lookup.',
          },
        );

        await workflowStep(
          page,
          'F4',
          'F4.3',
          'Follow "Open in main map" & verify exact stop parity',
          async () => {
            expect(routePopup.mainMapHref, 'Route stop popup must include Open in main map link').toBeTruthy();
            await page.goto(routePopup.mainMapHref, { waitUntil: 'load' });
            const mainPopup = await readOpenPopup(page, '#map .leaflet-popup-content');
            assertPopupMatchesLookup(mainPopup, routeLookup, routeViewType, '/routes -> / parity');

            if (routeViewType === 'osm') {
              expect(mainPopup.rows['Node ID']).toBe(routePopup.rows['Node ID']);
            } else {
              expect(mainPopup.rows.SLOID).toBe(routePopup.rows.SLOID);
            }
            expect(mainPopup.seeMatchesCount).toBe(routePopup.seeMatchesCount);
          },
          {
            summary: 'Follows the popup "Open in main map" deep-link and verifies the exact same stop opens on / with identical match count.',
          },
        );
      },
      {
        summary: 'Filters transit routes on /routes, inspects a stop on the embedded variant map, and verifies deep-link parity with the Main Map.',
        invariants: [
          'Route map stop popups match /api/lookup verbatim',
          '"Open in main map" opens the identical stop on /',
        ],
      },
    );

    guards.assertNoRuntimeErrors('F4 routes workflow');
  });

  test('F5: Inspect non-GTFS routes & GTFS ↔ SLOID stop mapping', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(60_000);
    const guards = await attachRuntimeGuards(page, baseURL);

    await withWorkflowTrace(
      page,
      testInfo,
      'F5',
      'Inspect GTFS ↔ SLOID stop mapping',
      async () => {
        await workflowStep(
          page,
          'F5',
          'F5.1',
          'Browse /routes/non-gtfs & switch to GTFS-SLOID map',
          async () => {
            await page.goto('/routes/non-gtfs', { waitUntil: 'load' });
            await expect(page.locator('.routes-page')).toBeVisible();
            await expect(page.locator('.routes-summary__text')).toBeVisible();

            const sloidTab = page.locator('.c-page-tabs__tab', { hasText: /SLOID/i });
            await expect(sloidTab).toBeVisible();
            await sloidTab.click();
            await expect(page).toHaveURL(/\/routes\/gtfs-stop-id-sloid/);
            await expect(page.locator('#routesGtfsStopIdSloidMap.leaflet-container')).toBeVisible({
              timeout: 15_000,
            });
            await expect(page.locator('#headerSummaryStats')).not.toBeEmpty({ timeout: 10_000 });

            await page.locator('#routesGtfsMatchedDropdown').click();
            await assertOpenOverlaysUnobstructed(page, 'GTFS-SLOID matched dropdown');
            await page.keyboard.press('Escape');
          },
          {
            summary: 'Verifies /routes/non-gtfs, navigates via tabs to the GTFS ↔ SLOID diagnostic map, and loads its live summary.',
          },
        );

        await workflowStep(
          page,
          'F5',
          'F5.2',
          'Search a GTFS / SLOID stop & inspect resolution popup',
          async () => {
            const mapParams = new URLSearchParams({ ...SWISS_BBOX, limit: '50' });
            const mapRes = await page.request.get(
              `/api/routes/gtfs-stop-id-sloid/map?${mapParams.toString()}`,
            );
            expect(mapRes.ok()).toBe(true);
            const payload = await mapRes.json();
            const atlasStop = Array.isArray(payload.atlas_stops) ? payload.atlas_stops[0] : null;
            const gtfsStop = Array.isArray(payload.gtfs_stops) ? payload.gtfs_stops[0] : null;
            const queryValue = atlasStop?.sloid || gtfsStop?.stop_id || '';
            expect(queryValue, 'Expected at least one stop in GTFS-SLOID map payload').not.toBe('');

            await page.locator('#routesGtfsStopIdSloidSearchInput').fill(queryValue);
            await page.locator('#routesGtfsStopIdSloidSearchButton').click();
            await expect(
              page.locator('#activeFilters .remove-gtfs-identifier-search').first(),
            ).toBeVisible({ timeout: 10_000 });

            const permalinkParam = atlasStop?.sloid
              ? `sloid=${encodeURIComponent(atlasStop.sloid)}`
              : `gtfs_stop_id=${encodeURIComponent(gtfsStop.stop_id)}`;
            await page.goto(`/routes/gtfs-stop-id-sloid?${permalinkParam}`, { waitUntil: 'load' });
            const popup = await readOpenPopup(page, '#routesGtfsStopIdSloidMap .leaflet-popup-content');
            expect(popup.heading).not.toBe('');
            expect(popup.rawText).toContain(queryValue);
          },
          {
            summary: 'Searches a stop identifier on the GTFS ↔ SLOID map, opens its permalink, and verifies the resolution popup.',
          },
        );
      },
      {
        summary: 'Reviews non-GTFS OSM routes and inspects how GTFS stop IDs resolve to ATLAS SLOIDs on the diagnostic map.',
        invariants: [
          'GTFS-SLOID search creates a removable filter chip and permalink focuses the matching stop popup',
        ],
      },
    );

    guards.assertNoRuntimeErrors('F5 non-GTFS & GTFS-SLOID');
  });
});
