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
  sampleDeterministic,
  storedOsmId,
  withVerificationSweep,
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

test.describe('F1, F2 & SWEEP_TOPOLOGY: Main map filters, stop permalink & topology sweep', () => {
  test('F1: Filter & search stops on the Main Map', async ({ page, baseURL }, testInfo) => {
    test.setTimeout(60_000);
    const guards = await attachRuntimeGuards(page, baseURL);
    const samples = await discoverTopologySamples(page.request);

    expect(samples.pureOneToMany, 'Seed DB must contain a pure 1:N matched stop').toBeTruthy();
    expect(samples.problemStats.all?.all ?? 0, 'Seed DB must contain problems').toBeGreaterThan(0);

    const sampleRow = samples.pureOneToMany.rows[0];
    const osmParam = publicOsmParam(sampleRow.osm_node_id);

    await withWorkflowTrace(
      page,
      testInfo,
      'F1',
      'Filter & search stops on Main Map',
      async () => {
        await workflowStep(
          page,
          'F1',
          'F1.1',
          'Load Main Map with URL filters & inspect active chips',
          async () => {
            await page.goto('/?problem_type=distance&priority=1', { waitUntil: 'load' });
            await expect(page.locator('#map.leaflet-container')).toBeVisible();

            const removeLinks = page.locator('#activeFilters .remove-filter');
            await expect(removeLinks.first()).toBeVisible();
            expect(await removeLinks.count()).toBeGreaterThanOrEqual(2);
          },
          {
            summary: 'Opens /?problem_type=distance&priority=1 and confirms the map viewport and filter chips initialize from URL parameters.',
          },
        );

        await workflowStep(
          page,
          'F1',
          'F1.2',
          'Clear chips, apply 3-filter combination & Clear all',
          async () => {
            const removeLinks = page.locator('#activeFilters .remove-filter');
            while ((await removeLinks.count()) > 0) {
              const before = await removeLinks.count();
              await removeLinks.first().click();
              await expect(removeLinks).toHaveCount(before - 1);
            }
            await expect(page.locator('#activeFilters')).toContainText(/All entries/i);

            await page.locator('#problemsDropdown').click();
            const distanceBox = page.locator('#problemType-distance');
            const attributesBox = page.locator('#problemType-attributes');
            const priority1Box = page.locator('#problemPriority-1');
            await expect(distanceBox).toBeVisible();
            await assertOpenOverlaysUnobstructed(page, 'main map problems dropdown');

            await distanceBox.check();
            await attributesBox.check();
            await priority1Box.check();
            await expect(page).toHaveURL(/problem_type=[^&]*distance/);
            await expect(page).toHaveURL(/priority=1/);

            const clearAll = page.locator('#clearAllFilters');
            await expect(clearAll).toBeVisible();
            await clearAll.click();
            await expect(distanceBox).not.toBeChecked();
            await expect(attributesBox).not.toBeChecked();
            await expect(priority1Box).not.toBeChecked();
            await expect(page).not.toHaveURL(/problem_type=/);
            await expect(page).not.toHaveURL(/priority=1/);
            await page.keyboard.press('Escape');
          },
          {
            summary: 'Checks that adding 3 filters reveals #clearAllFilters, updates the URL, and clicking Clear all resets both checkboxes and URL.',
          },
        );

        await workflowStep(
          page,
          'F1',
          'F1.3',
          'Pick a smart-search suggestion to focus a stop',
          async () => {
            const lookup = await fetchLookup(page.request, `osm=${osmParam}`);
            const candidateNames = [
              lookup.results[0]?.source?.name,
              lookup.results[0]?.osm?.name,
              lookup.results[0]?.source?.uic_ref,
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
            expect(searchTerm, 'Expected live suggestion from /api/search/suggest').not.toBe('');

            const input = page.locator('#smartSearchInput');
            await input.fill(searchTerm);
            const firstSuggestion = page
              .locator('#smartSearchSuggestions:not(.d-none) .search-suggestion')
              .first();
            await expect(firstSuggestion).toBeVisible({ timeout: 10_000 });
            await assertOpenOverlaysUnobstructed(page, 'main map search suggestions');

            const expectedRef =
              (await firstSuggestion.locator('.search-suggestion__ref').textContent())?.trim() || '';
            await firstSuggestion.click();

            await expect(page.locator('#activeFilters .remove-filter').first()).toBeVisible({
              timeout: 10_000,
            });
            if (expectedRef) {
              await expect(page.locator('#activeFilters')).toContainText(expectedRef);
            }
          },
          {
            summary: 'Types a stop name into smart search, picks the top autocomplete suggestion, and confirms the map focuses and adds a filter chip.',
          },
        );
      },
      {
        summary: 'Loads viewport stops on /, toggles problem & priority filters, and focuses stops via smart search autocomplete.',
        invariants: [
          'URL query parameters and active filter chips stay synchronized in both directions',
          'Dropdown menus and search suggestions are never occluded by map controls',
        ],
      },
    );

    guards.assertNoRuntimeErrors('F1 main map filters');
  });

  test('F2: Inspect a stop popup & reload its permalink', async ({ page, baseURL }, testInfo) => {
    test.setTimeout(60_000);
    const guards = await attachRuntimeGuards(page, baseURL);
    const samples = await discoverTopologySamples(page.request);

    const group = samples.pureOneToMany;
    expect(group, 'Seed DB must contain a 1:N matched stop').toBeTruthy();
    const distinctOsmIds = [...new Set(group.rows.map((r) => r.osm_node_id).filter(Boolean))];
    expect(distinctOsmIds.length, '1:N group needs at least 2 distinct OSM IDs').toBeGreaterThanOrEqual(2);
    const [osmA, osmB] = distinctOsmIds;

    let osmBParam = '';

    await withWorkflowTrace(
      page,
      testInfo,
      'F2',
      'Inspect a stop & share permalink',
      async () => {
        await workflowStep(
          page,
          'F2',
          'F2.1',
          'Open 1:N OSM stop permalink & verify /api/lookup parity',
          async () => {
            osmBParam = await openOsmPermalinkAndSettle(page, osmB);
            const lookupB = await fetchLookup(page.request, `osm=${osmBParam}`);
            const popup = await readOpenPopup(page);

            assertPopupMatchesLookup(popup, lookupB, 'osm', `1:N member ${osmBParam}`);
            expect(popup.rows['Node ID'], 'Popup morphed to sibling osmA!').toBe(storedOsmId(osmB));
            expect(popup.rawText, 'Initial popup leaked sibling osmA').not.toContain(storedOsmId(osmA));
          },
          {
            summary: 'Loads /?osm=<osmB> for the second OSM stop in a 1:N match and verifies exact Node ID, tags, and zero sibling leakage.',
          },
        );

        await workflowStep(
          page,
          'F2',
          'F2.2',
          'Open "See Matches" comparison for this stop',
          async () => {
            const showMatches = page.locator('.leaflet-popup-content [data-popup-action="show-matches"]');
            await expect(showMatches).toBeVisible();
            await showMatches.click();
            const unifiedText = await page
              .locator('.leaflet-popup-content .popup-unified-view')
              .innerText();
            expect(unifiedText).toContain(storedOsmId(osmB));
            expect(unifiedText).not.toContain(storedOsmId(osmA));
          },
          {
            summary: 'Expands the side-by-side ATLAS vs OSM comparison view and confirms the clicked OSM perspective stays intact without leaking sibling stops.',
          },
        );

        await workflowStep(
          page,
          'F2',
          'F2.3',
          'Copy permalink & reload the exact same stop',
          async () => {
            await page.locator('.leaflet-popup-content .popup-view-back').click();
            await page
              .context()
              .grantPermissions(['clipboard-read', 'clipboard-write'])
              .catch(() => {});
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
          },
          {
            summary: 'Copies the stop permalink, navigates away, reloads the copied URL, and verifies the exact same OSM stop reopens.',
          },
        );
      },
      {
        summary: 'Opens a 1:N matched OSM stop via permalink, verifies identity & match comparison with zero sibling leakage, and reloads its copied link.',
        invariants: [
          'Loading /?osm=<osmB> never morphs to sibling osmA after viewport refresh',
          'Popup fields, OSM URL, coordinates, and tag counts match /api/lookup verbatim',
          'Copy link round-trip reopens the exact same stop',
        ],
      },
    );

    guards.assertNoRuntimeErrors('F2 stop permalink');
  });

  test('SWEEP_TOPOLOGY: randomized multi-topology popup bijection sweep (1:N, N:1, disused, sloid_identifier)', async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(75_000);
    const guards = await attachRuntimeGuards(page, baseURL);
    const samples = await discoverTopologySamples(page.request);

    expect(samples.pureOneToMany, 'Seed DB must contain a 1:N matched stop').toBeTruthy();

    await withVerificationSweep(
      page,
      testInfo,
      'SWEEP_TOPOLOGY',
      'Multi-topology stop bijection sweep',
      async ({ recordCases }) => {
        let checked = 0;

        // 1. Every distinct member + ATLAS side of a 1:N group
        const group = samples.pureOneToMany;
        const uniqueRows = [];
        const seenOsm = new Set();
        for (const row of group.rows) {
          if (row.osm_node_id && !seenOsm.has(row.osm_node_id)) {
            seenOsm.add(row.osm_node_id);
            uniqueRows.push(row);
          }
        }
        const inspected = sampleDeterministic(uniqueRows, 3, 101);
        const seenPopupIds = new Set();
        for (const row of inspected) {
          const osmParam = await openOsmPermalinkAndSettle(page, row.osm_node_id);
          const lookupData = await fetchLookup(page.request, `osm=${osmParam}`);
          const popup = await readOpenPopup(page);
          assertPopupMatchesLookup(popup, lookupData, 'osm', `1:N ${osmParam}`);
          seenPopupIds.add(popup.rows['Node ID']);
          checked += 1;
        }
        expect(seenPopupIds.size).toBe(inspected.length);

        // ATLAS perspective of the 1:N group
        const atlasLookup = await fetchLookup(
          page.request,
          `sloid=${encodeURIComponent(group.sloid)}`,
        );
        await page.goto(`/?sloid=${encodeURIComponent(group.sloid)}`, { waitUntil: 'load' });
        const atlasPopup = await readOpenPopup(page);
        assertPopupMatchesLookup(atlasPopup, atlasLookup, 'atlas', `1:N ATLAS ${group.sloid}`);
        expect(atlasPopup.seeMatchesCount).toBeGreaterThanOrEqual(2);
        checked += 1;

        // 2. Direct zoom-19 map marker click
        const anchor = inspected[0];
        if (anchor?.osm_lat != null && anchor?.osm_lon != null) {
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
          checked += 1;
        }

        // 3. N:1 multi-ATLAS stop
        if (samples.manyToOneGroup) {
          const osmParam = await openOsmPermalinkAndSettle(page, samples.manyToOneGroup.osmNodeId);
          const lookupData = await fetchLookup(page.request, `osm=${osmParam}`);
          const popup = await readOpenPopup(page);
          assertPopupMatchesLookup(popup, lookupData, 'osm', `N:1 ${osmParam}`);
          expect(popup.seeMatchesCount).toBeGreaterThanOrEqual(2);
          await page.locator('.leaflet-popup-content [data-popup-action="show-matches"]').click();
          await expect(page.locator('.leaflet-popup-content .popup-match-tab')).toHaveCount(
            popup.seeMatchesCount,
          );
          checked += 1;
        }

        // 4. Disused OSM stop
        for (const disused of sampleDeterministic(samples.disused, 2, 202)) {
          const osmParam = await openOsmPermalinkAndSettle(page, disused.osm_node_id);
          const lookupData = await fetchLookup(page.request, `osm=${osmParam}`);
          const popup = await readOpenPopup(page);
          expect(popup.heading).toMatch(/Disused/i);
          expect(popup.rows.Status).toMatch(/Out of service/i);
          expect(popup.rows['Match Type']).toBeUndefined();
          expect(popup.seeMatchesCount).toBe(0);
          assertPopupMatchesLookup(popup, lookupData, 'osm', `disused ${osmParam}`);
          checked += 1;
        }

        // 5. sloid_identifier matched stop
        for (const sloidMatch of sampleDeterministic(samples.sloidIdentifier, 2, 303)) {
          const osmParam = await openOsmPermalinkAndSettle(page, sloidMatch.osm_node_id);
          const lookupData = await fetchLookup(page.request, `osm=${osmParam}`);
          const popup = await readOpenPopup(page);
          assertPopupMatchesLookup(popup, lookupData, 'osm', `sloid_identifier ${osmParam}`);
          expect(popup.rows['Match Type']).toBeTruthy();
          if (lookupData.results[0]?.osm?.tags?.['ref:sloid']) {
            expect(popup.rows.SLOID).toBe(String(lookupData.results[0].osm.tags['ref:sloid']));
          }
          checked += 1;
        }

        // 6. Random stop button + collapsible details
        await page.goto('/', { waitUntil: 'load' });
        await page.locator('#randomStopBtn').click();
        const randomPopup = page.locator('.leaflet-popup-content');
        await expect(randomPopup).toBeVisible({ timeout: 15_000 });
        const collapsible = randomPopup.locator('.collapsible-header').first();
        if (await collapsible.isVisible().catch(() => false)) {
          await collapsible.click();
        }
        checked += 1;

        recordCases(checked);
      },
      {
        backsWorkflow: 'F2',
        summary: 'Samples stops across 1:N, N:1, disused, sloid_identifier, zoom-19 clicks, and random stop to verify popup ↔ /api/lookup bijection.',
      },
    );

    guards.assertNoRuntimeErrors('SWEEP_TOPOLOGY');
  });
});
