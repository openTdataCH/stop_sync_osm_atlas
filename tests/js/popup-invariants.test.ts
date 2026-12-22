import type { AtlasMatchRow, OsmMatchRow } from '../../frontend/types/api';
import {
  buildOsmDataFromStop,
  type PopupStopData,
} from '../../frontend/src/components/popup-bubbles';
import { generatePopupHtml } from '../../frontend/src/components/popup-renderer';
import { formatArea } from '../../frontend/src/pages/problems-area';
import { parse as parseProblemsPermalink } from '../../frontend/src/pages/problems-permalink';
import { PROBLEMS_PAGE_TYPES, type AreaBounds } from '../../frontend/src/pages/problems-state';
import { AppConstants } from '../../frontend/src/shared/constants';
import { buildOsmBrowseUrl, toPublicOsmParam, toStoredOsmId } from '../../frontend/src/shared/osm';
import {
  encodeParams,
  formatMapHash,
  parseMapHash,
  stopParams,
} from '../../frontend/src/shared/permalinks';
import { array, bool, float, forAll, int, pick, record, str, subset, type Gen } from './property-helpers';

const RUNS = 100;
const ALPHA_NUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const SAFE_TAG_KEY_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789_:';
const SAFE_TEXT_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 -_/.,:;äöüéèà';

const genOsmStoredId: Gen<string> = (rng) => {
  const digits = String(int(100000, 999999999)(rng));
  return bool()(rng) ? digits : `way_${digits}`;
};

const genSloid: Gen<string> = (rng) =>
  `ch:1:sloid:${int(1000, 99999)(rng)}:${int(0, 9)(rng)}:${int(1, 999)(rng)}`;

const genSwissLat = float(45.8, 47.8, 6);
const genSwissLon = float(5.9, 10.5, 6);

const XSS_PAYLOADS: readonly string[] = [
  '<script>window.__xss=1</script>',
  '<img src=x onerror=alert(1)>',
  '" onmouseover="alert(1)" data-bad="',
  "' onclick='alert(1)'",
  'javascript:alert(1)',
  '<svg/onload=alert(1)>',
  '</textarea><script>evil()</script>',
  'Zürich HB & Genève <quai 1> "A" \'B\' 🚊',
  'a"b\'c<d>e&f',
  '"><a href="javascript:alert(1)">click</a>',
  'data:text/html,<script>alert(1)</script>',
  'normal-stop-name',
];

const genXssOrText: Gen<string> = (rng) =>
  bool()(rng) ? pick(XSS_PAYLOADS)(rng) : str(SAFE_TEXT_CHARS, 1, 24)(rng);

function parseHtml(html: string): HTMLDivElement {
  const container = document.createElement('div');
  container.innerHTML = html;
  return container;
}

describe('Layer 3 frontend property invariants', () => {
  test('1. OSM identity immunity to sibling pollution in buildOsmDataFromStop', () => {
    const genCase = (rng: Parameters<Gen<unknown>>[0]) => {
      const targetId = genOsmStoredId(rng);
      const siblingCount = int(1, 5)(rng);
      const siblings: OsmMatchRow[] = [];
      for (let i = 0; i < siblingCount; i += 1) {
        let siblingId = genOsmStoredId(rng);
        while (siblingId === targetId) {
          siblingId = genOsmStoredId(rng);
        }
        siblings.push({
          osm_id: 1000 + i,
          osm_node_id: siblingId,
          osm_name: `SIBLING_NAME_${i}_${siblingId}`,
          osm_local_ref: `SIB_${i}`,
          osm_operator: `SIB_OP_${i}`,
          osm_lat: genSwissLat(rng),
          osm_lon: genSwissLon(rng),
          distance_m: float(1, 200, 1)(rng),
          match_type: 'distance_only_candidate',
          osm_tags: { name: `SIBLING_TAG_${i}`, sibling_only: String(i) },
        });
      }

      const targetTags: Record<string, string> = {
        highway: 'bus_stop',
        target_marker: targetId,
      };

      const stop: PopupStopData = {
        id: int(1, 999)(rng),
        stop_type: 'matched',
        is_osm_node: pick([true, false, undefined] as const)(rng),
        sloid: genSloid(rng),
        osm_node_id: targetId,
        osm_name: bool()(rng) ? `TARGET_${targetId}` : null,
        osm_local_ref: bool()(rng) ? String(int(1, 30)(rng)) : null,
        osm_lat: genSwissLat(rng),
        osm_lon: genSwissLon(rng),
        distance_m: float(0.5, 100, 1)(rng),
        match_type: 'sloid_identifier',
        osm_tags: targetTags,
        osm_matches: siblings,
      };

      return { stop, targetId, siblings, targetTags };
    };

    forAll(202601, RUNS, genCase, ({ stop, targetId, siblings, targetTags }) => {
      const result = buildOsmDataFromStop(stop);
      expect(result.osm_node_id).toBe(targetId);
      expect(result.id).toBe(stop.id);
      expect(result.osm_lat).toBe(stop.osm_lat);
      expect(result.osm_lon).toBe(stop.osm_lon);
      expect(result.osm_tags).toEqual(targetTags);
      for (const sibling of siblings) {
        expect(result.osm_node_id).not.toBe(sibling.osm_node_id);
        expect(result.osm_name).not.toBe(sibling.osm_name);
        expect(result.osm_operator).not.toBe(sibling.osm_operator);
      }
    });
  });

  test('2. Match comparison perspective fidelity in generatePopupHtml(stop, "osm")', () => {
    const genCase = (rng: Parameters<Gen<unknown>>[0]) => {
      const targetId = genOsmStoredId(rng);
      const siblingIds: string[] = [];
      const siblingCount = int(1, 4)(rng);
      const osmMatches: OsmMatchRow[] = [];

      for (let i = 0; i < siblingCount; i += 1) {
        let sibId = genOsmStoredId(rng);
        while (sibId === targetId || siblingIds.includes(sibId)) {
          sibId = genOsmStoredId(rng);
        }
        siblingIds.push(sibId);
        osmMatches.push({
          osm_id: 2000 + i,
          osm_node_id: sibId,
          osm_name: `Sibling ${sibId}`,
          osm_lat: genSwissLat(rng),
          osm_lon: genSwissLon(rng),
          distance_m: float(1, 80, 1)(rng),
          match_type: 'sloid_identifier',
        });
      }

      const atlasMatchCount = int(0, 3)(rng);
      const atlasMatches: AtlasMatchRow[] = [];
      for (let i = 0; i < atlasMatchCount; i += 1) {
        atlasMatches.push({
          id: 500 + i,
          sloid: genSloid(rng),
          uic_ref: `85${int(10000, 99999)(rng)}`,
          atlas_designation: String(int(1, 12)(rng)),
          atlas_designation_official: `Station ${i}`,
          atlas_business_org_abbr: 'SBB',
          atlas_lat: genSwissLat(rng),
          atlas_lon: genSwissLon(rng),
          distance_m: float(0.5, 50, 1)(rng),
          match_type: 'sloid_identifier',
        });
      }

      const stop: PopupStopData = {
        id: int(1, 400)(rng),
        stop_type: 'matched',
        is_osm_node: pick([true, false, undefined] as const)(rng),
        sloid: genSloid(rng),
        atlas_lat: genSwissLat(rng),
        atlas_lon: genSwissLon(rng),
        atlas_designation: 'A',
        atlas_designation_official: 'Primary Station',
        osm_node_id: targetId,
        osm_name: `Target ${targetId}`,
        osm_lat: genSwissLat(rng),
        osm_lon: genSwissLon(rng),
        distance_m: float(0.5, 50, 1)(rng),
        match_type: 'sloid_identifier',
        osm_matches: osmMatches,
        ...(atlasMatches.length > 0 ? { atlas_matches: atlasMatches } : {}),
      };

      return { stop, targetId, siblingIds, expectedCards: Math.max(1, atlasMatches.length) };
    };

    forAll(202602, RUNS, genCase, ({ stop, targetId, siblingIds, expectedCards }) => {
      const html = generatePopupHtml(stop, 'osm', { permalinks: true });
      const root = parseHtml(html);
      const unified = root.querySelector('.popup-unified-view');
      expect(unified).not.toBeNull();

      const cards = Array.from(unified!.querySelectorAll('.popup-compare'));
      expect(cards).toHaveLength(expectedCards);

      const expectedBrowseUrl = buildOsmBrowseUrl(targetId);
      for (const card of cards) {
        const idRow = Array.from(card.querySelectorAll('tbody tr')).find(
          (row) => row.querySelector('th')?.textContent?.trim() === 'ID',
        );
        expect(idRow).toBeDefined();
        const osmCell = idRow!.querySelectorAll('td')[1];
        expect(osmCell?.textContent?.trim()).toBe(targetId);

        const osmHeadLink = card.querySelector<HTMLAnchorElement>('thead th.popup-compare-osm a');
        expect(osmHeadLink?.getAttribute('href')).toBe(expectedBrowseUrl);
      }

      const unifiedText = unified!.innerHTML;
      for (const siblingId of siblingIds) {
        expect(unifiedText).not.toContain(siblingId);
      }
    });
  });

  test('3. Tag table conservation law across arbitrary osm_tags records', () => {
    const SHOWN_TAG_TO_ROW_LABEL: Readonly<Record<string, string>> = {
      uic_ref: 'OSM UIC Ref',
      'ref:sloid': 'SLOID',
      name: 'Name',
      uic_name: 'UIC Name',
      local_ref: 'Local Ref',
      network: 'Network',
      operator: 'Operator',
      'operator:wikidata': 'Operator Wikidata',
      'network:wikidata': 'Network Wikidata',
    };
    const SHOWN_KEYS = Object.keys(SHOWN_TAG_TO_ROW_LABEL);

    const genCase = (rng: Parameters<Gen<unknown>>[0]) => {
      const osmTags: Record<string, string> = {};
      const shownSubset = subset(SHOWN_KEYS)(rng);
      for (const key of shownSubset) {
        osmTags[key] = str(SAFE_TEXT_CHARS, 1, 18)(rng).trim() || 'val';
      }

      const extraCount = int(shownSubset.length === 0 ? 1 : 0, 8)(rng);
      for (let i = 0; i < extraCount; i += 1) {
        const rawKey = `tag_${str(SAFE_TAG_KEY_CHARS, 1, 10)(rng)}_${i}`;
        osmTags[rawKey] = str(SAFE_TEXT_CHARS, 0, 20)(rng);
      }

      const fieldVal = (key: string): string | null => {
        if (!(key in osmTags)) return bool()(rng) ? 'unrelated_field' : null;
        return pick([osmTags[key]!, `${osmTags[key]!}_diff`, null] as const)(rng);
      };

      const stopType = pick(['matched', 'osm_unmatched', 'osm_disused'] as const)(rng);
      const stop: PopupStopData = {
        id: int(1, 500)(rng),
        stop_type: stopType,
        is_osm_node: true,
        uic_ref: bool()(rng) ? `85${int(10000, 99999)(rng)}` : null,
        isOperatorMismatch: bool()(rng),
        osm_node_id: genOsmStoredId(rng),
        osm_lat: genSwissLat(rng),
        osm_lon: genSwissLon(rng),
        osm_name: fieldVal('name'),
        osm_uic_name: fieldVal('uic_name'),
        osm_uic_ref: fieldVal('uic_ref'),
        osm_local_ref: fieldVal('local_ref'),
        osm_network: fieldVal('network'),
        osm_operator: fieldVal('operator'),
        osm_operator_wikidata: fieldVal('operator:wikidata'),
        osm_network_wikidata: fieldVal('network:wikidata'),
        osm_tags: osmTags,
        ...(stopType === 'matched'
          ? {
              atlas_matches: [
                {
                  sloid: genSloid(rng),
                  atlas_lat: genSwissLat(rng),
                  atlas_lon: genSwissLon(rng),
                  match_type: 'sloid_identifier',
                },
              ],
            }
          : {}),
      };

      return { stop, osmTags };
    };

    forAll(202603, RUNS, genCase, ({ stop, osmTags }) => {
      const html = generatePopupHtml(stop, 'osm');
      const root = parseHtml(html);
      const bubble = root.querySelector('.popup-initial-view .osm-match') ?? root.querySelector('.osm-match');
      expect(bubble).not.toBeNull();

      const keys = Object.keys(osmTags);
      const tagBtn = Array.from(bubble!.querySelectorAll<HTMLButtonElement>('.collapsible-header')).find(
        (btn) => /OSM tags \(\d+\)/.test(btn.textContent ?? ''),
      );
      expect(tagBtn).toBeDefined();
      expect(tagBtn!.textContent).toContain(`OSM tags (${keys.length})`);

      const mainRows = new Map<string, string>();
      for (const tr of Array.from(bubble!.querySelectorAll('.popup-table tr'))) {
        const tds = tr.querySelectorAll('td');
        const label = (tds[0]?.textContent ?? '').replace(/:$/, '').trim();
        let value = tds[1]?.textContent ?? '';
        if (label === 'OSM UIC Ref') {
          value = value.replace(/ \(differs\)$/, '');
        }
        if (label === 'Operator') {
          value = value.replace(/ \(!Operator Mismatch!\)$/, '');
        }
        mainRows.set(label, value);
      }

      const tagRows = new Map<string, string>();
      for (const tr of Array.from(bubble!.querySelectorAll('.popup-osm-tags tr'))) {
        const tds = tr.querySelectorAll('td');
        const k = tds[0]?.textContent ?? '';
        const v = tds[1]?.textContent ?? '';
        tagRows.set(k, v);
      }

      for (const [key, value] of Object.entries(osmTags)) {
        const inTagTable = tagRows.has(key);
        const mainLabel = SHOWN_TAG_TO_ROW_LABEL[key];
        const inMainTableWithSameValue = Boolean(
          mainLabel && value !== '' && mainRows.get(mainLabel) === value,
        );

        expect(inTagTable || inMainTableWithSameValue).toBe(true);
        if (inTagTable) {
          expect(tagRows.get(key)).toBe(value);
          expect(inMainTableWithSameValue).toBe(false);
        }
      }

      // No unexpected keys in the tags table.
      for (const key of tagRows.keys()) {
        expect(Object.prototype.hasOwnProperty.call(osmTags, key)).toBe(true);
      }

      if (tagRows.size === 0) {
        expect(bubble!.textContent).toContain('Every tag is shown above.');
      }
    });
  });

  test('4. Universal XSS / HTML escaping invariant across all popup fields', () => {
    const genCase = record({
      viewType: pick(['atlas', 'osm'] as const),
      stopType: pick(['matched', 'atlas_unmatched', 'osm_unmatched', 'osm_disused'] as const),
      id: genXssOrText,
      sloid: genXssOrText,
      uic_ref: genXssOrText,
      atlas_designation: genXssOrText,
      atlas_designation_official: genXssOrText,
      atlas_business_org_abbr: genXssOrText,
      osm_node_id: (rng: Parameters<Gen<unknown>>[0]) =>
        bool()(rng) ? genXssOrText(rng) : genOsmStoredId(rng),
      osm_name: genXssOrText,
      osm_uic_name: genXssOrText,
      osm_uic_ref: genXssOrText,
      osm_local_ref: genXssOrText,
      osm_network: genXssOrText,
      osm_operator: genXssOrText,
      osm_operator_wikidata: genXssOrText,
      osm_network_wikidata: genXssOrText,
      osm_lifecycle: genXssOrText,
      match_type: genXssOrText,
      routeId: genXssOrText,
      routeName: genXssOrText,
      tagPairs: array(record({ k: genXssOrText, v: genXssOrText }), 1, 5),
    });

    forAll(202604, RUNS, genCase, (sample) => {
      const osmId = sample.osm_node_id;
      const osmTags: Record<string, string> = {};
      for (const { k, v } of sample.tagPairs) {
        if (k && k !== '__proto__' && k !== 'constructor' && k !== 'prototype') {
          osmTags[k] = v;
        }
      }
      osmTags['ref:sloid'] = sample.sloid;

      const stop: PopupStopData = {
        id: sample.id,
        stop_type: sample.stopType,
        is_osm_node: sample.viewType === 'osm',
        sloid: sample.sloid,
        uic_ref: sample.uic_ref,
        atlas_designation: sample.atlas_designation,
        atlas_designation_official: sample.atlas_designation_official,
        atlas_business_org_abbr: sample.atlas_business_org_abbr,
        atlas_lat: 47.3769,
        atlas_lon: 8.5417,
        osm_node_id: osmId,
        osm_name: sample.osm_name,
        osm_uic_name: sample.osm_uic_name,
        osm_uic_ref: sample.osm_uic_ref,
        osm_local_ref: sample.osm_local_ref,
        osm_network: sample.osm_network,
        osm_operator: sample.osm_operator,
        osm_operator_wikidata: sample.osm_operator_wikidata,
        osm_network_wikidata: sample.osm_network_wikidata,
        osm_lifecycle: sample.stopType === 'osm_disused' ? sample.osm_lifecycle : null,
        osm_lat: 47.377,
        osm_lon: 8.5418,
        distance_m: 12.3,
        match_type: sample.match_type,
        osm_tags: osmTags,
        routes_gtfs: [
          { route_id: sample.routeId, route_name_short: sample.routeName, direction_id: '0' },
        ],
        routes_osm: [
          { route_id: sample.routeId, route_name: sample.routeName, direction_id: '1' },
        ],
        atlas_matches: [
          {
            sloid: sample.sloid,
            uic_ref: sample.uic_ref,
            atlas_designation: sample.atlas_designation,
            atlas_designation_official: sample.atlas_designation_official,
            atlas_business_org_abbr: sample.atlas_business_org_abbr,
            atlas_lat: 47.3769,
            atlas_lon: 8.5417,
            distance_m: 12.3,
            match_type: sample.match_type,
          },
        ],
        osm_matches: [
          {
            osm_node_id: osmId,
            osm_name: sample.osm_name,
            osm_operator: sample.osm_operator,
            osm_lat: 47.377,
            osm_lon: 8.5418,
            distance_m: 12.3,
            match_type: sample.match_type,
            osm_tags: osmTags,
          },
        ],
      };

      const html = generatePopupHtml(stop, sample.viewType, {
        enableFilterLinks: true,
        enableRouteLinks: true,
        permalinks: true,
        mainMapUrl: (type, ref) =>
          ref ? `/?${encodeURIComponent(type)}=${encodeURIComponent(String(ref))}` : null,
      });
      const root = parseHtml(html);

      expect(root.querySelectorAll('script, iframe, object, embed')).toHaveLength(0);

      for (const el of Array.from(root.querySelectorAll('*'))) {
        for (const attr of Array.from(el.attributes)) {
          expect(attr.name.toLowerCase().startsWith('on')).toBe(false);
        }

        const href = el.getAttribute('href');
        if (href !== null) {
          const normalizedHref = href.trim().toLowerCase();
          expect(normalizedHref.startsWith('javascript:')).toBe(false);
          expect(normalizedHref.startsWith('data:')).toBe(false);
        }

        if (el.getAttribute('target') === '_blank') {
          const relTokens = new Set((el.getAttribute('rel') ?? '').trim().split(/\s+/));
          expect(relTokens.has('noopener')).toBe(true);
          expect(relTokens.has('noreferrer')).toBe(true);
        }
      }
    });
  });

  test('5. Permalink codec round-trip for map hashes, stop params, and problems filters', () => {
    // 5a. Map hash and stop params round-trip
    const genMapCase = record({
      zoom: int(AppConstants.MAP.MIN_ZOOM, AppConstants.MAP.MAX_ZOOM),
      lat: float(AppConstants.MAP.MAX_BOUNDS[0][0], AppConstants.MAP.MAX_BOUNDS[1][0], 5),
      lon: float(AppConstants.MAP.MAX_BOUNDS[0][1], AppConstants.MAP.MAX_BOUNDS[1][1], 5),
      sloid: genSloid,
      osmStored: genOsmStoredId,
    });

    forAll(202605, RUNS, genMapCase, ({ zoom, lat, lon, sloid, osmStored }) => {
      const hash = formatMapHash(zoom, lat, lon);
      const parsed = parseMapHash(hash);
      expect(parsed).not.toBeNull();
      expect(parsed!.zoom).toBe(zoom);
      expect(Math.abs(parsed!.center[0] - lat)).toBeLessThan(1e-4);
      expect(Math.abs(parsed!.center[1] - lon)).toBeLessThan(1e-4);

      const atlasEncoded = encodeParams(stopParams('atlas', sloid));
      expect(new URLSearchParams(atlasEncoded).get('sloid')).toBe(sloid);

      const osmEncoded = encodeParams(stopParams('osm', osmStored));
      const osmPublic = new URLSearchParams(osmEncoded).get('osm');
      expect(osmPublic).toBe(toPublicOsmParam(osmStored));
      expect(toStoredOsmId(osmPublic)).toBe(osmStored);
    });

    // 5b. Problems permalink filter & focus round-trip
    const genProblemsCase = (rng: Parameters<Gen<unknown>>[0]) => {
      const selectedTypes = subset(PROBLEMS_PAGE_TYPES)(rng);
      const selectedPriorities = subset(['1', '2', '3'] as const)(rng);
      const rawOps = array(str(ALPHA_NUM, 2, 8), 0, 4)(rng);
      const atlasOperators = Array.from(new Set(rawOps));

      let area: AreaBounds | null = null;
      if (bool()(rng)) {
        const w = float(5.5, 9.5, 5)(rng);
        const e = float(w + 0.01, 10.9, 5)(rng);
        const s = float(45.5, 47.0, 5)(rng);
        const n = float(s + 0.01, 47.9, 5)(rng);
        area = [w, s, e, n];
      }

      const focusMode = pick(['none', 'sloid', 'node', 'way', 'both'] as const)(rng);
      const sloid = focusMode === 'sloid' || focusMode === 'both' ? genSloid(rng) : null;
      const osmPublic =
        focusMode === 'node'
          ? `node/${int(1, 999999999)(rng)}`
          : focusMode === 'way'
            ? `way/${int(1, 999999999)(rng)}`
            : focusMode === 'both'
              ? `${bool()(rng) ? 'node' : 'way'}/${int(1, 999999999)(rng)}`
              : null;

      return { selectedTypes, selectedPriorities, atlasOperators, area, sloid, osmPublic };
    };

    forAll(202606, RUNS, genProblemsCase, (state) => {
      const query = encodeParams({
        problem_type: state.selectedTypes.join(','),
        priority: state.selectedPriorities.join(','),
        atlas_operator: state.atlasOperators.join(','),
        bbox: formatArea(state.area),
        sloid: state.sloid,
        osm: state.osmPublic,
      });

      const parsed = parseProblemsPermalink(query ? `?${query}` : '');
      const expectedTypes =
        state.selectedTypes.length === PROBLEMS_PAGE_TYPES.length ? [] : state.selectedTypes;

      expect(parsed.problemTypes).toEqual(expectedTypes);
      expect(parsed.priorities).toEqual(state.selectedPriorities);
      expect(parsed.atlasOperators).toEqual(state.atlasOperators);
      expect(parsed.area).toEqual(state.area);
      expect(parsed.invalidStop).toBe(false);

      if (state.sloid || state.osmPublic) {
        expect(parsed.focus).toEqual({
          sloid: state.sloid,
          osm_node_id: state.osmPublic ? toStoredOsmId(state.osmPublic) : null,
        });
      } else {
        expect(parsed.focus).toBeNull();
      }
    });
  });
});
