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
  storedOsmId,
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
                  rows[th.textContent.replace(/:$/, '').trim()] = tds.map((td) => td.textContent.trim()).join(' | ');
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

test.describe('W4, W5 & W6: Problems triage, Route browser & GTFS-SLOID map', () => {
  test('W4: problems triage, filters, Next/Prev sync & cross-view main-map parity', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(75_000);
    const guards = await attachRuntimeGuards(page, baseURL);

    await withWorkflowTrace(
      page,
      testInfo,
      'W4',
      'Problems triage & main-map parity',
      async () => {
        await workflowStep(page, 'W4', 'W4.1', 'Load /problems and inspect initial entry + popup', async () => {
          await page.goto('/problems', { waitUntil: 'load' });
          await expect(page.locator('#problemMap.leaflet-container')).toBeVisible();
          await expect(page.locator('#problemTypeDisplay')).not.toHaveText('Loading...', {
            timeout: 15_000,
          });
          await expect(page.locator('#actionButtonsContent .issue-container').first()).toBeVisible();
          await expect(page.locator('#problemMap .leaflet-popup-content')).toBeVisible({
            timeout: 15_000,
          });
        });

        await workflowStep(page, 'W4', 'W4.2', 'Exercise priority, problem type, and area filters', async () => {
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
          await expect(page).not.toHaveURL(/distance/);
          await page.locator('#filterProblemTypeDistance').check();
          await expect(page).not.toHaveURL(/problem_type=/);
          await page.keyboard.press('Escape');

          await page.locator('#areaFilterButton').click();
          await expect(page.locator('#areaModal')).toBeVisible();
          await page.locator('#areaModal .btn-close').click();
          await expect(page.locator('#areaModal')).toBeHidden();
        });

        await workflowStep(page, 'W4', 'W4.3', 'Next/Prev navigation keeps URL, card & popup in sync', async () => {
          await expect(page.locator('#problemTypeDisplay')).not.toHaveText('Loading...', {
            timeout: 15_000,
          });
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
        });

        await workflowStep(page, 'W4', 'W4.4', 'Check SLOID row & OSM tags on identifier/sloid_identifier problem', async () => {
          const listRes = await page.request.get('/api/problems?limit=100');
          expect(listRes.ok()).toBe(true);
          const listBody = await listRes.json();
          const problems = Array.isArray(listBody.problems) ? listBody.problems : [];

          const target =
            problems.find((p) => p.problem === 'identifier' && p.osm_node_id) ||
            problems.find((p) => p.match_type === 'sloid_identifier' && p.osm_node_id) ||
            problems.find((p) => p.osm_node_id);

          if (target) {
            const osmParam = publicOsmParam(target.osm_node_id);
            const focusUrl =
              target.problem === 'identifier'
                ? `/problems?problem_type=identifier&osm=${osmParam}`
                : `/problems?osm=${osmParam}`;
            await page.goto(focusUrl, { waitUntil: 'load' });
            await expect(page.locator('#problemTypeDisplay')).not.toHaveText('Loading...', {
              timeout: 15_000,
            });
            const popup = await readOpenPopup(page, '#problemMap .leaflet-popup-content');
            if (popup.rows['Node ID']) {
              const lookupData = await fetchLookup(
                page.request,
                `osm=${publicOsmParam(popup.rows['Node ID'])}`,
              );
              assertPopupMatchesLookup(popup, lookupData, 'osm', '/problems identifier OSM popup');
              if (lookupData.results[0]?.osm?.tags?.['ref:sloid']) {
                expect(popup.rows.SLOID).toBe(String(lookupData.results[0].osm.tags['ref:sloid']));
              }
            }
          }
        });

        await workflowStep(page, 'W4', 'W4.5', 'Cross-view /problems <-> / main-map popup & lookup parity', async () => {
          const problemPopup = await readOpenPopup(page, '#problemMap .leaflet-popup-content');
          const isOsm = Boolean(problemPopup.rows['Node ID']);
          const stopParam = isOsm
            ? `osm=${publicOsmParam(problemPopup.rows['Node ID'])}`
            : `sloid=${encodeURIComponent(problemPopup.rows.SLOID)}`;
          expect(stopParam, 'Open /problems popup must expose Node ID or SLOID').toBeTruthy();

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
        });
      },
    );

    guards.assertNoRuntimeErrors('W4 problems workflow');
  });

  test('W5: route browser filters, variant map stop popup & Open in main map parity', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(75_000);
    const guards = await attachRuntimeGuards(page, baseURL);

    await withWorkflowTrace(
      page,
      testInfo,
      'W5',
      'Route browser comparison & Open in main map parity',
      async () => {
        await workflowStep(page, 'W5', 'W5.1', 'Load /routes and exercise status, operator & search filters', async () => {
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

          await page.goto('/routes', { waitUntil: 'load' });
          await expect(page.locator('.route-card').first()).toBeVisible();
        });

        let routePopup = null;
        let routeViewType = 'atlas';
        let routeLookup = null;

        await workflowStep(page, 'W5', 'W5.2', 'Expand variant map, open stop popup & verify against /api/lookup', async () => {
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

          // Zoom in until labeled DOM markers appear (zoom >= 18), then re-center on the first
          // comparison row (if present) and click a marker that is actually inside routeMap's viewport.
          await routeMap.scrollIntoViewIfNeeded();
          const markers = routeMap.locator('.leaflet-marker-icon.custom-div-icon');
          const zoomIn = routeMap.locator('.leaflet-control-zoom-in');
          for (let clicks = 0; clicks < 7; clicks += 1) {
            if ((await markers.count()) > 0) {
              break;
            }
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
        });

        await workflowStep(page, 'W5', 'W5.3', 'Follow Open in main map link and assert exact stop parity', async () => {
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
        });
      },
    );

    guards.assertNoRuntimeErrors('W5 routes workflow');
  });

  test('W6: non-GTFS routes & GTFS-SLOID diagnostic map', async ({ page, baseURL }, testInfo) => {
    test.setTimeout(60_000);
    const guards = await attachRuntimeGuards(page, baseURL);

    await withWorkflowTrace(
      page,
      testInfo,
      'W6',
      'Non-GTFS routes & GTFS-SLOID diagnostic map',
      async () => {
        await workflowStep(page, 'W6', 'W6.1', 'Load /routes/non-gtfs and verify cards or empty state', async () => {
          await page.goto('/routes/non-gtfs', { waitUntil: 'load' });
          await expect(page.locator('.routes-page')).toBeVisible();
          await expect(page.locator('.routes-summary__text')).toBeVisible();
        });

        await workflowStep(page, 'W6', 'W6.2', 'Switch to GTFS-SLOID map & verify summary + dropdown overlays', async () => {
          const sloidTab = page.locator('.c-page-tabs__tab', { hasText: /SLOID/i });
          await expect(sloidTab).toBeVisible();
          await sloidTab.click();
          await expect(page).toHaveURL(/\/routes\/gtfs-stop-id-sloid/);
          await expect(page.locator('#routesGtfsStopIdSloidMap.leaflet-container')).toBeVisible({
            timeout: 15_000,
          });

          const summaryRes = await page.request.get('/api/routes/gtfs-stop-id-sloid/summary');
          expect(summaryRes.ok()).toBe(true);
          await expect(page.locator('#headerSummaryStats')).not.toBeEmpty({ timeout: 10_000 });

          await page.locator('#routesGtfsMatchedDropdown').click();
          await assertOpenOverlaysUnobstructed(page, 'GTFS-SLOID matched dropdown');
          await page.keyboard.press('Escape');
        });

        await workflowStep(page, 'W6', 'W6.3', 'Search a GTFS-SLOID stop and inspect its popup details', async () => {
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
          ).toBeVisible({
            timeout: 10_000,
          });

          const permalinkParam = atlasStop?.sloid
            ? `sloid=${encodeURIComponent(atlasStop.sloid)}`
            : `gtfs_stop_id=${encodeURIComponent(gtfsStop.stop_id)}`;
          await page.goto(`/routes/gtfs-stop-id-sloid?${permalinkParam}`, { waitUntil: 'load' });
          const popup = await readOpenPopup(page, '#routesGtfsStopIdSloidMap .leaflet-popup-content');
          expect(popup.heading).not.toBe('');
          expect(popup.rawText).toContain(queryValue);
        });
      },
    );

    guards.assertNoRuntimeErrors('W6 non-GTFS & GTFS-SLOID');
  });
});
