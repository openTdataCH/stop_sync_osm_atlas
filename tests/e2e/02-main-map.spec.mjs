import { test, expect } from '@playwright/test';
import {
  attachRuntimeGuards,
  assertOpenOverlaysUnobstructed,
  assertPopupMatchesLookup,
  clickInViewportMarker,
  discoverTopologySamples,
  fetchLookup,
  publicOsmParam,
  readOpenPopup,
  storedOsmId,
  withWorkflowTrace,
  workflowStep,
} from './helpers.mjs';

async function openOsmPermalinkAndSettle(page, osmId) {
  const osmParam = publicOsmParam(osmId);
  const stopByIdDone = page.waitForResponse(
    (r) => r.url().includes('/api/stop_by_id') && r.status() === 200,
  );
  const dataDone = page.waitForResponse(
    (r) => r.url().includes('/api/data') && r.status() === 200,
  );
  const popupDone = page.waitForResponse(
    (r) => r.url().includes('/api/stop_popup') && r.status() === 200,
  );
  await page.goto(`/?osm=${osmParam}`, { waitUntil: 'load' });
  await Promise.all([stopByIdDone, dataDone, popupDone]);
  await page.waitForTimeout(350);
  return osmParam;
}

test.describe('W2 & W3: Main map filters, search, permalinks & multi-stop popup bijection', () => {
  test('W2: filter chips, 1:N osmB permalink stability, copy link round-trip & search suggest', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(60_000);
    const guards = await attachRuntimeGuards(page, baseURL);

    // Seed topology precondition check — fail loudly instead of silently skipping.
    const samples = await discoverTopologySamples(page.request);
    expect(samples.matched.length, 'Seed DB must contain matched stops').toBeGreaterThan(0);
    expect(
      samples.atlasUnmatched.length + samples.osmUnmatched.length,
      'Seed DB must contain unmatched stops',
    ).toBeGreaterThan(0);
    expect(
      samples.oneToManyGroups.length,
      'Seed DB must contain at least one 1:N multi-OSM matched stop',
    ).toBeGreaterThan(0);
    expect(samples.problemStats.all?.all ?? 0, 'Seed DB must contain problems').toBeGreaterThan(0);

    const group = samples.pureOneToMany;
    const distinctOsmIds = [...new Set(group.rows.map((r) => r.osm_node_id).filter(Boolean))];
    expect(distinctOsmIds.length, '1:N group needs at least 2 distinct OSM IDs').toBeGreaterThanOrEqual(2);
    const [osmA, osmB] = distinctOsmIds;

    await withWorkflowTrace(
      page,
      testInfo,
      'W2',
      'Main map viewport, filters, search & permalink stability',
      async () => {
        await workflowStep(page, 'W2', 'W2.1', 'Filter chip add, remove, and clear round-trip', async () => {
          await page.goto('/?problem_type=distance&priority=1', { waitUntil: 'load' });
          await expect(page.locator('#map.leaflet-container')).toBeVisible();

          const removeLinks = page.locator('#activeFilters .remove-filter');
          await expect(removeLinks.first()).toBeVisible();
          expect(await removeLinks.count()).toBeGreaterThanOrEqual(2);

          while ((await removeLinks.count()) > 0) {
            const before = await removeLinks.count();
            await removeLinks.first().click();
            await expect(removeLinks).toHaveCount(before - 1);
          }
          await expect(page.locator('#activeFilters')).toContainText(/All entries/i);
          await expect(page).not.toHaveURL(/problem_type=distance/);
          await expect(page).not.toHaveURL(/priority=1/);

          await page.locator('#problemsDropdown').click();
          const distanceBox = page.locator('#problemType-distance');
          const attributesBox = page.locator('#problemType-attributes');
          const priority1Box = page.locator('#problemPriority-1');
          await expect(distanceBox).toBeVisible();
          await assertOpenOverlaysUnobstructed(page, 'main map problems dropdown');
          // Select 3 filters (> inlineLimit of 2) so the collapsible summary row & #clearAllFilters appear.
          await distanceBox.check();
          await attributesBox.check();
          await priority1Box.check();
          await expect(page).toHaveURL(/problem_type=distance/);
          await expect(page).toHaveURL(/priority=1/);

          const clearAll = page.locator('#clearAllFilters');
          await expect(clearAll).toBeVisible();
          await clearAll.click();
          await expect(distanceBox).not.toBeChecked();
          await expect(attributesBox).not.toBeChecked();
          await expect(priority1Box).not.toBeChecked();
          await expect(page).not.toHaveURL(/problem_type=distance/);
          await expect(page).not.toHaveURL(/priority=1/);
          await page.keyboard.press('Escape');
        });

        let osmBParam = '';
        await workflowStep(page, 'W2', 'W2.2', 'Direct load /?osm=<osmB> does not morph to osmA', async () => {
          osmBParam = await openOsmPermalinkAndSettle(page, osmB);
          const popup = await readOpenPopup(page);
          expect(popup.rows['Node ID'], 'Popup morphed to sibling osmA!').toBe(storedOsmId(osmB));
          expect(popup.rows['Node ID']).not.toBe(storedOsmId(osmA));
          expect(new URL(page.url()).searchParams.get('osm')).toBe(osmBParam);
        });

        await workflowStep(page, 'W2', 'W2.3', 'Copy link round-trip restores exact osmB popup', async () => {
          await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
          const copyBtn = page.locator('.leaflet-popup-content .popup-copy-link').first();
          await expect(copyBtn).toBeVisible();
          await copyBtn.click();

          const clipboardUrl = await page
            .evaluate(() => navigator.clipboard?.readText?.().catch(() => ''))
            .catch(() => '');
          const roundTripUrl =
            clipboardUrl && clipboardUrl.includes('osm=') ? clipboardUrl : page.url();
          expect(new URL(roundTripUrl).searchParams.get('osm')).toBe(osmBParam);

          await page.goto('about:blank');
          await page.goto(roundTripUrl, { waitUntil: 'load' });
          const reloadedPopup = await readOpenPopup(page);
          expect(reloadedPopup.rows['Node ID']).toBe(storedOsmId(osmB));
        });

        await workflowStep(page, 'W2', 'W2.4', 'Smart search suggestion pick focuses exact stop', async () => {
          const lookupB = await fetchLookup(page.request, `osm=${osmBParam}`);
          const candidateNames = [
            lookupB.results[0]?.source?.name,
            lookupB.results[0]?.osm?.name,
            lookupB.results[0]?.source?.uic_ref,
          ].filter((v) => typeof v === 'string' && v.trim().length >= 2);

          let searchTerm = '';
          for (const candidate of candidateNames) {
            const probe = candidate.trim().slice(0, 24);
            const res = await page.request.get(
              `/api/search/suggest?q=${encodeURIComponent(probe)}`,
            );
            if (res.ok()) {
              const body = await res.json();
              if (Array.isArray(body.results) && body.results.length > 0) {
                searchTerm = probe;
                break;
              }
            }
          }
          expect(searchTerm, 'Expected at least one live suggestion from /api/search/suggest').not.toBe('');

          await page.goto('/', { waitUntil: 'load' });
          await expect(page.locator('#map.leaflet-container')).toBeVisible();

          const input = page.locator('#smartSearchInput');
          await input.fill(searchTerm);
          const firstSuggestion = page.locator('#smartSearchSuggestions:not(.d-none) .search-suggestion').first();
          await expect(firstSuggestion).toBeVisible({ timeout: 10_000 });
          await assertOpenOverlaysUnobstructed(page, 'main map search suggestions');

          const expectedRef = (await firstSuggestion.locator('.search-suggestion__ref').textContent())?.trim() || '';
          await firstSuggestion.click();

          await expect(page.locator('#activeFilters .remove-filter').first()).toBeVisible({ timeout: 10_000 });
          if (expectedRef) {
            await expect(page.locator('#activeFilters')).toContainText(expectedRef);
          }
        });

        await workflowStep(page, 'W2', 'W2.5', 'Random stop button opens popup and exercises controls', async () => {
          await page.goto('/', { waitUntil: 'load' });
          await page.locator('#randomStopBtn').click();

          const popup = page.locator('.leaflet-popup-content');
          await expect(popup).toBeVisible({ timeout: 15_000 });

          const showMatchesBtn = popup.locator('[data-popup-action="show-matches"]').first();
          if (await showMatchesBtn.isVisible().catch(() => false)) {
            await showMatchesBtn.click();
            const backBtn = popup.locator('.popup-view-back').first();
            await expect(backBtn).toBeVisible();
            await backBtn.click();
          }

          const collapsible = popup.locator('.collapsible-header').first();
          if (await collapsible.isVisible().catch(() => false)) {
            await collapsible.click();
          }
        });
      },
    );

    guards.assertNoRuntimeErrors('W2 main map');
  });

  test('W3: multi-stop topology (1:N, N:1, disused, sloid_identifier) & popup bijection', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(75_000);
    const guards = await attachRuntimeGuards(page, baseURL);
    const samples = await discoverTopologySamples(page.request);

    expect(samples.pureOneToMany, 'Seed DB must contain a 1:N matched stop').toBeTruthy();

    await withWorkflowTrace(
      page,
      testInfo,
      'W3',
      'Multi-stop topology & popup bijection',
      async () => {
        await workflowStep(page, 'W3', 'W3.1', '1:N multi-OSM popup bijection & zero sibling leakage', async () => {
          const group = samples.pureOneToMany;
          const uniqueRows = [];
          const seenOsm = new Set();
          for (const row of group.rows) {
            if (row.osm_node_id && !seenOsm.has(row.osm_node_id)) {
              seenOsm.add(row.osm_node_id);
              uniqueRows.push(row);
            }
          }
          const inspected = uniqueRows.slice(0, 3);
          const seenPopupNodeIds = new Set();

          for (const row of inspected) {
            const osmParam = await openOsmPermalinkAndSettle(page, row.osm_node_id);
            const lookupData = await fetchLookup(page.request, `osm=${osmParam}`);
            const popup = await readOpenPopup(page);

            assertPopupMatchesLookup(popup, lookupData, 'osm', `1:N member ${osmParam}`);
            seenPopupNodeIds.add(popup.rows['Node ID']);

            const otherIds = inspected
              .map((r) => storedOsmId(r.osm_node_id))
              .filter((id) => id !== storedOsmId(row.osm_node_id));

            // Initial view must never leak sibling OSM node IDs.
            for (const otherId of otherIds) {
              expect(popup.rawText, `Initial popup for ${osmParam} leaked sibling ${otherId}`).not.toContain(otherId);
            }

            // Unified "See Matches" view must preserve clicked OSM perspective with zero sibling leakage.
            const showMatches = page.locator('.leaflet-popup-content [data-popup-action="show-matches"]');
            await expect(showMatches).toBeVisible();
            await showMatches.click();
            const unifiedText = await page.locator('.leaflet-popup-content .popup-unified-view').innerText();
            expect(unifiedText).toContain(storedOsmId(row.osm_node_id));
            for (const otherId of otherIds) {
              expect(unifiedText, `See Matches for ${osmParam} leaked sibling ${otherId}`).not.toContain(otherId);
            }
            await page.locator('.leaflet-popup-content .popup-view-back').click();
          }

          expect(seenPopupNodeIds.size, '1:N OSM popups must have pairwise-distinct Node IDs').toBe(
            inspected.length,
          );

          // Check ATLAS perspective of the same 1:N group.
          const atlasLookup = await fetchLookup(
            page.request,
            `sloid=${encodeURIComponent(group.sloid)}`,
          );
          await page.goto(`/?sloid=${encodeURIComponent(group.sloid)}`, { waitUntil: 'load' });
          const atlasPopup = await readOpenPopup(page);
          assertPopupMatchesLookup(atlasPopup, atlasLookup, 'atlas', `1:N ATLAS ${group.sloid}`);
          expect(atlasPopup.seeMatchesCount).toBeGreaterThanOrEqual(2);

          // Also verify direct zoom-19 map marker clicking opens a valid popup matching /api/lookup.
          // OSM markers display 'P' (platform), 'S' (railway_station), or 'O' (stop_position/other).
          const anchor = inspected[0];
          if (anchor.osm_lat != null && anchor.osm_lon != null) {
            await page.goto(`/#map=19/${anchor.osm_lat}/${anchor.osm_lon}`, { waitUntil: 'load' });
            const osmMarkers = page.locator('#map .leaflet-marker-icon.custom-div-icon', {
              hasText: /^[POS]$/,
            });
            await clickInViewportMarker(page, page.locator('#map'), osmMarkers);
            const markerPopup = await readOpenPopup(page);
            expect(markerPopup.rows['Node ID']).toBeTruthy();
            const markerLookup = await fetchLookup(
              page.request,
              `osm=${publicOsmParam(markerPopup.rows['Node ID'])}`,
            );
            assertPopupMatchesLookup(markerPopup, markerLookup, 'osm', 'zoom-19 marker click');
          }
        });

        if (samples.manyToOneGroup) {
          await workflowStep(page, 'W3', 'W3.2', 'N:1 multi-ATLAS popup bijection & match tabs', async () => {
            const osmParam = await openOsmPermalinkAndSettle(page, samples.manyToOneGroup.osmNodeId);
            const lookupData = await fetchLookup(page.request, `osm=${osmParam}`);
            const popup = await readOpenPopup(page);
            assertPopupMatchesLookup(popup, lookupData, 'osm', `N:1 ${osmParam}`);
            expect(popup.seeMatchesCount).toBeGreaterThanOrEqual(2);

            await page.locator('.leaflet-popup-content [data-popup-action="show-matches"]').click();
            const matchTabs = page.locator('.leaflet-popup-content .popup-match-tab');
            await expect(matchTabs).toHaveCount(popup.seeMatchesCount);
          });
        }

        if (samples.disused.length > 0) {
          await workflowStep(page, 'W3', 'W3.3', 'Disused OSM stop popup invariants', async () => {
            const disused = samples.disused[0];
            const osmParam = await openOsmPermalinkAndSettle(page, disused.osm_node_id);
            const lookupData = await fetchLookup(page.request, `osm=${osmParam}`);
            const popup = await readOpenPopup(page);

            expect(popup.heading).toMatch(/Disused/i);
            expect(popup.rows.Status).toMatch(/Out of service/i);
            expect(popup.rows['Match Type']).toBeUndefined();
            expect(popup.seeMatchesCount).toBe(0);
            assertPopupMatchesLookup(popup, lookupData, 'osm', `disused ${osmParam}`);
          });
        }

        if (samples.sloidIdentifier.length > 0) {
          await workflowStep(page, 'W3', 'W3.4', 'sloid_identifier matched stop popup invariants', async () => {
            const sloidStop = samples.sloidIdentifier[0];
            const osmParam = await openOsmPermalinkAndSettle(page, sloidStop.osm_node_id);
            const lookupData = await fetchLookup(page.request, `osm=${osmParam}`);
            const popup = await readOpenPopup(page);

            expect(popup.rows['Match Type']).toContain('sloid_identifier');
            if (lookupData.results[0]?.osm?.tags?.['ref:sloid']) {
              expect(popup.rows.SLOID).toBe(String(lookupData.results[0].osm.tags['ref:sloid']));
            }
            assertPopupMatchesLookup(popup, lookupData, 'osm', `sloid_identifier ${osmParam}`);
          });
        }
      },
    );

    guards.assertNoRuntimeErrors('W3 topology & popup bijection');
  });
});
