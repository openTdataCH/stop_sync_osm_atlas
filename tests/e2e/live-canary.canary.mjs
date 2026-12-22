import { test, expect } from '@playwright/test';
import {
  attachRuntimeGuards,
  assertPopupMatchesLookup,
  discoverTopologySamples,
  fetchLookup,
  publicOsmParam,
  readOpenPopup,
  storedOsmId,
} from './helpers.mjs';

const CANARY_BBOX = {
  min_lat: '46.15',
  max_lat: '46.30',
  min_lon: '7.25',
  max_lon: '7.45',
};

test.describe('W12: Read-only live production canary (opt-in via LIVE_CANARY=1)', () => {
  test('verifies live /api/lookup, 1:N popup bijection, /problems <-> / parity, and optional Overpass check', async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    const guards = await attachRuntimeGuards(page, baseURL);

    // 1. Discover live stops in a focused Swiss bbox (fast on full 60k-stop production DB).
    const samples = await discoverTopologySamples(page.request, {
      bbox: CANARY_BBOX,
      limit: '600',
    });
    expect(samples.matched.length, 'Live DB returned zero matched stops in canary bbox').toBeGreaterThan(0);

    const anchorStop = samples.pureOneToMany?.rows[0] ?? samples.matched[0];
    const anchorParam = anchorStop.osm_node_id
      ? `osm=${publicOsmParam(anchorStop.osm_node_id)}`
      : `sloid=${encodeURIComponent(anchorStop.sloid)}`;

    // 2. Verify live /api/lookup contract & attribution.
    const lookupData = await fetchLookup(page.request, anchorParam);
    expect(lookupData.count).toBeGreaterThanOrEqual(1);
    expect(lookupData.snapshot?.attribution).toBeTruthy();

    // 3. Verify 1:N multi-OSM popup bijection if a 1:N group exists in the sampled bbox.
    if (samples.pureOneToMany) {
      const osmIds = [
        ...new Set(samples.pureOneToMany.rows.map((r) => r.osm_node_id).filter(Boolean)),
      ].slice(0, 2);
      const seen = new Set();
      for (const osmId of osmIds) {
        const param = publicOsmParam(osmId);
        const memberLookup = await fetchLookup(page.request, `osm=${param}`);

        await page.goto(`/?osm=${param}`, { waitUntil: 'load' });
        const popup = await readOpenPopup(page);
        assertPopupMatchesLookup(popup, memberLookup, 'osm', `live 1:N ${param}`);
        seen.add(popup.rows['Node ID']);
      }
      expect(seen.size, 'Live 1:N OSM nodes must render distinct Node IDs').toBe(osmIds.length);
    }

    // 4. Verify live /problems <-> / parity.
    await page.goto('/problems', { waitUntil: 'load' });
    await expect(page.locator('#problemTypeDisplay')).not.toHaveText('Loading...', {
      timeout: 20_000,
    });
    const problemPopup = await readOpenPopup(page, '#problemMap .leaflet-popup-content');
    const isOsm = Boolean(problemPopup.rows['Node ID']);
    const parityParam = isOsm
      ? `osm=${publicOsmParam(problemPopup.rows['Node ID'])}`
      : `sloid=${encodeURIComponent(problemPopup.rows.SLOID)}`;
    const parityLookup = await fetchLookup(page.request, parityParam);

    await page.goto(`/?${parityParam}`, { waitUntil: 'load' });
    const mainPopup = await readOpenPopup(page, '#map .leaflet-popup-content');
    assertPopupMatchesLookup(mainPopup, parityLookup, isOsm ? 'osm' : 'atlas', 'live parity');
    if (isOsm) {
      expect(mainPopup.rows['Node ID']).toBe(problemPopup.rows['Node ID']);
    } else {
      expect(mainPopup.rows.SLOID).toBe(problemPopup.rows.SLOID);
    }

    // 5. Optional Overpass existence check for the live OSM element.
    if (process.env.CHECK_OVERPASS === '1' && anchorStop.osm_node_id) {
      const stored = storedOsmId(anchorStop.osm_node_id);
      const kind = stored.startsWith('way_') ? 'way' : 'node';
      const numericId = stored.replace(/^way_/, '');
      const overpassRes = await page.request.post('https://overpass-api.de/api/interpreter', {
        form: { data: `[out:json][timeout:10];${kind}(${numericId});out ids;` },
      });
      expect(overpassRes.ok(), `Overpass check failed (${overpassRes.status()})`).toBe(true);
      const overpassJson = await overpassRes.json();
      expect(
        Array.isArray(overpassJson.elements) && overpassJson.elements.length > 0,
        `Expected live OSM ${kind}/${numericId} to exist in Overpass`,
      ).toBe(true);
    }

    guards.assertNoRuntimeErrors('W12 live canary');
  });
});
