import { existsSync, mkdirSync, readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test, expect } from '@playwright/test';

// 1x1 transparent PNG so Leaflet external tile requests resolve cleanly offline
// without polluting console.error or slowing down tests.
const TRANSPARENT_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const OSM_TILE_RE = /^https:\/\/(?:[a-z0-9-]+\.)?tile\.openstreetmap\.org\//i;
const OSM_TILE_TIMEOUT_MS = 2000;
const OSM_TILE_UA =
  'stop-sync-osm-atlas-ci/1.0 (+https://github.com/openTdataCH/stop_sync_osm_atlas)';
const osmTileCache = new Map();

export const APP_ROUTES = [
  { path: '/', readySelector: '#map.leaflet-container' },
  { path: '/problems', readySelector: '#problemMap.leaflet-container' },
  { path: '/routes', readySelector: '.routes-page' },
  { path: '/routes/non-gtfs', readySelector: '.routes-page' },
  { path: '/routes/gtfs-stop-id-sloid', readySelector: '#routesGtfsStopIdSloidMap.leaflet-container' },
  { path: '/operators', readySelector: '.operators-page' },
  { path: '/data/analytics', readySelector: '.stats-page' },
  { path: '/data/export', readySelector: '#reportForm' },
  { path: '/docs', readySelector: '#docsPage' },
  { path: '/quality', readySelector: '#qualityContent' },
];

export const SWISS_BBOX = {
  min_lat: '45.5',
  max_lat: '48.0',
  min_lon: '5.5',
  max_lon: '11.0',
};

const activeTraces = new WeakMap();

function isTracingEnabled() {
  return process.env.E2E_TRACE === '1';
}

function getTraceDir() {
  return resolve(process.env.E2E_TRACE_DIR || join(process.cwd(), 'quality', 'raw', 'e2e-trace'));
}

export function traceHeaders(workflowId, stepId) {
  return isTracingEnabled()
    ? { 'X-E2E-Workflow': workflowId, 'X-E2E-Step': stepId }
    : {};
}

export function publicOsmParam(rawId) {
  const text = String(rawId || '').trim();
  if (!text) return '';
  if (/^(node|way)\/\d+$/i.test(text)) return text.toLowerCase();
  if (/^way_(\d+)$/i.test(text)) return `way/${text.slice(4)}`;
  return `node/${text}`;
}

export function storedOsmId(rawId) {
  const text = String(rawId || '').trim();
  if (!text) return '';
  const match = /^(node|way)\/(\d+)$/i.exec(text);
  if (match) return match[1].toLowerCase() === 'way' ? `way_${match[2]}` : match[2];
  return text;
}

export function parseCoordsText(coordText) {
  const match = /\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)/.exec(String(coordText || ''));
  if (!match) return null;
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
}

export async function fetchLookup(request, queryParam) {
  const res = await request.get(`/api/lookup?${queryParam}`);
  expect(res.ok(), `GET /api/lookup?${queryParam} failed (${res.status()})`).toBe(true);
  return res.json();
}

/**
 * Attaches strict runtime guards (pageerror, console.error, same-origin HTTP >= 400)
 * and stubs third-party network traffic (e.g. map tiles) so tests stay deterministic.
 */
export async function attachRuntimeGuards(page, baseURL) {
  const origin = new URL(baseURL).origin;
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];

  page.on('pageerror', (error) => {
    pageErrors.push(error.message || String(error));
  });

  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    }
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.startsWith(origin) && response.status() >= 400) {
      failedRequests.push(`${response.status()} ${url}`);
    }
  });

  page.on('requestfailed', (request) => {
    const url = request.url();
    const errorText = request.failure()?.errorText || 'unknown';
    // Ignore benign cancellations triggered by rapid navigation or filter-change aborts.
    if (url.startsWith(origin) && !/ERR_ABORTED|NS_BINDING_ABORTED|cancelled/i.test(errorText)) {
      failedRequests.push(`FAILED (${errorText}) ${url}`);
    }
  });

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) {
      return route.continue();
    }
    if (req.resourceType() === 'image') {
      const traceCtx = activeTraces.get(page);
      const allowLiveTiles =
        Boolean(traceCtx?.captureShots) &&
        !traceCtx.workflowId.toUpperCase().startsWith('SWEEP') &&
        OSM_TILE_RE.test(url);
      if (allowLiveTiles) {
        const cached = osmTileCache.get(url);
        if (cached) {
          return route.fulfill({
            status: 200,
            contentType: cached.contentType,
            body: cached.body,
          });
        }
        try {
          const res = await route.fetch({
            timeout: OSM_TILE_TIMEOUT_MS,
            headers: { ...req.headers(), 'User-Agent': OSM_TILE_UA },
          });
          if (res.ok()) {
            const body = await res.body();
            const contentType = res.headers()['content-type'] || 'image/png';
            if (osmTileCache.size < 256) {
              osmTileCache.set(url, { body, contentType });
            }
            return route.fulfill({ status: 200, contentType, body });
          }
        } catch {
          // Fall back silently to transparent PNG on timeout or tile-server throttling.
        }
      }
      return route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: TRANSPARENT_PNG,
      });
    }
    return route.abort();
  });

  return {
    assertNoRuntimeErrors(contextLabel = '') {
      const prefix = contextLabel ? `[${contextLabel}] ` : '';
      expect(pageErrors, `${prefix}Unexpected uncaught pageerror`).toEqual([]);
      expect(consoleErrors, `${prefix}Unexpected console.error`).toEqual([]);
      expect(failedRequests, `${prefix}Unexpected failed same-origin requests`).toEqual([]);
    },
  };
}

/**
 * Universal overlay occlusion and viewport-containment guard.
 * Zero-cost no-op when no dropdown, tooltip, popover, info tip, or suggestion list is open.
 */
export async function assertOpenOverlaysUnobstructed(page, contextLabel = '') {
  const issues = await page.evaluate(() => {
    const OVERLAY_SELECTOR =
      '.dropdown-menu.show, .tooltip.show, .popover.show, .c-info-tip__note, .search-suggestions:not(.d-none)';
    const INTERACTIVE_SELECTOR = 'button, a, input, [role^="menuitem"], [role="option"]';
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const found = [];

    const describeEl = (el) => {
      if (!el) return '<null>';
      const cls = typeof el.className === 'string' ? el.className.trim() : '';
      const id = el.id ? `#${el.id}` : '';
      return `<${el.tagName.toLowerCase()}${id}${cls ? ` class="${cls}"` : ''}>`;
    };

    const isVisible = (el) => {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      if (parseFloat(style.opacity || '1') <= 0.01) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    for (const overlay of document.querySelectorAll(OVERLAY_SELECTOR)) {
      if (!isVisible(overlay)) continue;
      const style = getComputedStyle(overlay);
      // Closed .c-info-tip__note relies on opacity:0 + pointer-events:none (and may be mid-transition).
      if (overlay.classList.contains('c-info-tip__note') && style.pointerEvents === 'none') {
        continue;
      }

      const overlayRect = overlay.getBoundingClientRect();
      const overlayDesc = describeEl(overlay);

      if (
        overlayRect.left < -2 ||
        overlayRect.top < -2 ||
        overlayRect.right > vw + 2 ||
        overlayRect.bottom > vh + 2
      ) {
        found.push(
          `overlay out of viewport: ${overlayDesc} rect=[${Math.round(overlayRect.left)},${Math.round(overlayRect.top)},${Math.round(overlayRect.right)},${Math.round(overlayRect.bottom)}] viewport=${vw}x${vh}`,
        );
      }

      // Non-interactive overlays like Bootstrap .tooltip.show use pointer-events:none,
      // so skip hit-testing on them while keeping viewport containment above.
      if (style.pointerEvents === 'none') continue;

      const interactiveChildren = Array.from(overlay.querySelectorAll(INTERACTIVE_SELECTOR)).filter(
        (child) => {
          if (!isVisible(child)) return false;
          const r = child.getBoundingClientRect();
          // Skip children scrolled out of a scrollable dropdown's visible viewport.
          return r.bottom > overlayRect.top + 1 && r.top < overlayRect.bottom - 1 &&
            r.right > overlayRect.left + 1 && r.left < overlayRect.right - 1;
        },
      );

      const targets = interactiveChildren.length > 0 ? interactiveChildren : [overlay];
      if (overlay.classList.contains('c-info-tip__note') && !targets.includes(overlay)) {
        targets.push(overlay);
      }

      for (const target of targets) {
        const clientRects = target.getClientRects();
        const rawRect =
          target.tagName === 'A' && clientRects.length > 1
            ? clientRects[0]
            : target.getBoundingClientRect();
        const left = Math.max(rawRect.left, overlayRect.left, 0);
        const top = Math.max(rawRect.top, overlayRect.top, 0);
        const right = Math.min(rawRect.right, overlayRect.right, vw);
        const bottom = Math.min(rawRect.bottom, overlayRect.bottom, vh);
        const width = right - left;
        const height = bottom - top;
        if (width < 2 || height < 2) continue;

        const insetX = Math.min(6, Math.max(1, Math.floor(width / 4)));
        const insetY = Math.min(6, Math.max(1, Math.floor(height / 4)));
        const points = [
          ['top-left', left + insetX, top + insetY],
          ['top-right', right - insetX, top + insetY],
          ['bottom-left', left + insetX, bottom - insetY],
          ['bottom-right', right - insetX, bottom - insetY],
          ['center', left + width / 2, top + height / 2],
        ];

        for (const [corner, x, y] of points) {
          const hit = document.elementFromPoint(x, y);
          if (hit !== null && !overlay.contains(hit)) {
            found.push(
              `overlay occluded at ${corner} (${Math.round(x)},${Math.round(y)}): ` +
                `${describeEl(target)} inside ${overlayDesc} covered by ${describeEl(hit)}`,
            );
            break;
          }
        }
      }
    }

    return found;
  });

  const prefix = contextLabel ? `[${contextLabel}] ` : '';
  expect(
    issues,
    `${prefix}Open overlay occlusion/containment violations:\n${issues.slice(0, 8).join('\n')}`,
  ).toEqual([]);
}

/**
 * Checks universal geometric invariants in the live browser layout engine:
 * 1. Zero horizontal page overflow (body.scrollWidth <= innerWidth)
 * 2. Zero viewport bleed outside intentional horizontal scrollers / Leaflet panes
 * 3. Zero silent horizontal clipping inside overflow-x: hidden|clip containers
 * 4. Every open overlay is inside the viewport and unobstructed
 */
export async function assertLayoutInvariants(page, contextLabel = '') {
  const issues = await page.evaluate(() => {
    const vw = window.innerWidth;
    const found = [];

    if (document.body.scrollWidth > vw + 1) {
      found.push(`body horizontal overflow: scrollWidth=${document.body.scrollWidth} > vw=${vw}`);
    }

    for (const el of document.querySelectorAll('*')) {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;

      // 1. Elements bleeding past the right edge of the viewport
      if (rect.right > vw + 2 && rect.left < vw) {
        let insideHScroll = false;
        for (let parent = el.parentElement; parent; parent = parent.parentElement) {
          const ps = getComputedStyle(parent);
          if (ps.overflowX === 'auto' || ps.overflowX === 'scroll') {
            insideHScroll = true;
            break;
          }
          if (ps.overflowX === 'hidden' || ps.overflowX === 'clip') break;
        }
        if (!insideHScroll && !el.closest('.leaflet-pane')) {
          found.push(
            `viewport bleed: <${el.tagName.toLowerCase()} class="${String(el.className)}"> ` +
            `right=${Math.round(rect.right)} > vw=${vw}`,
          );
        }
      }

      // 2. Silent horizontal clipping inside overflow: hidden|clip containers
      const classText = typeof el.className === 'string' ? el.className : '';
      const isVisuallyHidden = classText.includes('visually-hidden');
      if (
        (style.overflowX === 'hidden' || style.overflowX === 'clip') &&
        el !== document.documentElement &&
        el !== document.body &&
        !isVisuallyHidden &&
        style.textOverflow !== 'ellipsis' &&
        !el.closest('.leaflet-container') &&
        el.clientWidth > 0 &&
        el.scrollWidth > el.clientWidth + 3
      ) {
        found.push(
          `silent clip: <${el.tagName.toLowerCase()} class="${classText}"> ` +
          `scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth}`,
        );
      }
    }

    return found;
  });

  const prefix = contextLabel ? `[${contextLabel}] ` : '';
  expect(issues, `${prefix}Layout invariant violations:\n${issues.slice(0, 8).join('\n')}`).toEqual([]);
  await assertOpenOverlaysUnobstructed(page, contextLabel);
}

/**
 * Finds and clicks a Leaflet marker whose bounding box lies inside both its map container
 * and the browser viewport (Leaflet keeps off-screen markers in the DOM inside overflow:hidden panes).
 */
export async function clickInViewportMarker(page, containerLocator, markerLocator, timeout = 15_000) {
  await containerLocator.scrollIntoViewIfNeeded();
  let chosenIndex = -1;
  await expect
    .poll(
      async () => {
        const containerBox = await containerLocator.boundingBox();
        if (!containerBox) return -1;
        const viewport = page.viewportSize() || { width: 1280, height: 800 };
        const minX = Math.max(containerBox.x + 4, 4);
        const maxX = Math.min(containerBox.x + containerBox.width - 4, viewport.width - 4);
        const minY = Math.max(containerBox.y + 4, 4);
        const maxY = Math.min(containerBox.y + containerBox.height - 4, viewport.height - 4);

        const count = await markerLocator.count();
        for (let i = 0; i < count; i += 1) {
          const box = await markerLocator.nth(i).boundingBox().catch(() => null);
          if (!box || box.width <= 0 || box.height <= 0) continue;
          const cx = box.x + box.width / 2;
          const cy = box.y + box.height / 2;
          if (cx >= minX && cx <= maxX && cy >= minY && cy <= maxY) {
            chosenIndex = i;
            return i;
          }
        }
        return -1;
      },
      { timeout, message: 'Expected at least one Leaflet marker inside the visible map container' },
    )
    .toBeGreaterThanOrEqual(0);

  await markerLocator.nth(chosenIndex).click();
}

/**
 * Parses the currently visible `.leaflet-popup-content` into structured fields for bijection checks.
 */
export async function readOpenPopup(page, scopeSelector = '.leaflet-popup-content') {
  const popup = page.locator(scopeSelector).first();
  await expect(popup).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(
      async () =>
        popup.evaluate((root) => {
          const text = (root.textContent || '').trim();
          return Boolean(
            root.querySelector('table.popup-table tr, h5') && !/^Loading\b/i.test(text),
          );
        }),
      { timeout: 15_000, message: `Timed out waiting for popup content in ${scopeSelector}` },
    )
    .toBe(true);
  return popup.evaluate((root) => {
    const initialView = root.querySelector('.popup-initial-view');
    const unifiedView = root.querySelector('.popup-unified-view');
    const view =
      initialView && getComputedStyle(initialView).display !== 'none'
        ? initialView
        : unifiedView && getComputedStyle(unifiedView).display !== 'none'
          ? unifiedView
          : root;

    const heading = view.querySelector('h5')?.textContent?.trim() || '';
    const rows = {};
    for (const tr of view.querySelectorAll('table.popup-table tr')) {
      const th = tr.querySelector('th');
      const tds = Array.from(tr.querySelectorAll('td'));
      if (th && tds.length > 0) {
        const label = th.textContent.replace(/:$/, '').trim();
        rows[label] = tds.map((td) => td.textContent.trim()).join(' | ');
      } else if (tds.length >= 2) {
        const label = tds[0].textContent.replace(/:$/, '').trim();
        rows[label] = tds[1].textContent.trim();
      }
    }

    const osmBrowseLink = view.querySelector(
      'a[href*="openstreetmap.org/node/"], a[href*="openstreetmap.org/way/"]',
    );
    const osmEditLink = view.querySelector('a.osm-editor-link');
    const copyBtn = view.querySelector('button.popup-copy-link');
    const mainMapLink = view.querySelector('a.popup-main-map-link');

    let osmTagsCount = null;
    for (const btn of view.querySelectorAll('.collapsible-header, .popup-details-tab')) {
      const match = /(?:OSM tags|Tags)\s*\((\d+)\)/i.exec(btn.textContent || '');
      if (match) {
        osmTagsCount = Number(match[1]);
        break;
      }
    }

    let seeMatchesCount = 0;
    const matchesBtn = root.querySelector('[data-popup-action="show-matches"]');
    if (matchesBtn) {
      const text = matchesBtn.textContent || '';
      const countMatch = /See Matches\s*\((\d+)\)/i.exec(text);
      seeMatchesCount = countMatch ? Number(countMatch[1]) : 1;
    }

    return {
      heading,
      rows,
      osmBrowseHref: osmBrowseLink?.getAttribute('href') ?? null,
      osmEditHref: osmEditLink?.getAttribute('href') ?? null,
      copyLinkRef: copyBtn?.getAttribute('data-permalink-ref') ?? null,
      copyLinkType: copyBtn?.getAttribute('data-permalink-type') ?? null,
      mainMapHref: mainMapLink?.getAttribute('href') ?? null,
      osmTagsCount,
      seeMatchesCount,
      rawText: (root.textContent || '').replace(/\s+/g, ' ').trim(),
    };
  });
}

/**
 * Verifies an open stop popup against the authoritative `/api/lookup` response.
 */
export function assertPopupMatchesLookup(popup, lookupData, viewType, contextLabel = '') {
  const prefix = contextLabel ? `[${contextLabel}] ` : '';
  expect(lookupData.count, `${prefix}Expected lookup match`).toBeGreaterThanOrEqual(1);
  const first = lookupData.results[0];

  if (viewType === 'osm') {
    expect(first.osm, `${prefix}Lookup result missing osm block`).toBeTruthy();
    const expectedStored = storedOsmId(first.osm.id);
    expect(popup.rows['Node ID'], `${prefix}Node ID mismatch`).toBe(expectedStored);
    expect(popup.osmBrowseHref, `${prefix}OSM browse href mismatch`).toBe(first.osm.url);
    expect(popup.osmEditHref, `${prefix}OSM iD editor href missing`).toContain('openstreetmap.org/edit');
    if (popup.copyLinkRef !== null) {
      expect(popup.copyLinkRef, `${prefix}Copy link ref mismatch`).toBe(expectedStored);
    }

    const coords = parseCoordsText(popup.rows.Coord);
    if (coords && first.osm.lat != null && first.osm.lon != null) {
      expect(Math.abs(coords.lat - first.osm.lat), `${prefix}OSM lat drift`).toBeLessThan(0.00005);
      expect(Math.abs(coords.lon - first.osm.lon), `${prefix}OSM lon drift`).toBeLessThan(0.00005);
    }

    const tags = first.osm.tags;
    if (tags && typeof tags === 'object' && Object.keys(tags).length > 0) {
      expect(popup.osmTagsCount, `${prefix}OSM tags count mismatch`).toBe(Object.keys(tags).length);
    }

    const expectedDegree = lookupData.results.filter(
      (r) => r.stop_type === 'matched' && Boolean(r.source),
    ).length;
    expect(popup.seeMatchesCount, `${prefix}See Matches degree mismatch`).toBe(expectedDegree);
    return;
  }

  expect(first.source, `${prefix}Lookup result missing source block`).toBeTruthy();
  expect(popup.rows.SLOID, `${prefix}SLOID mismatch`).toBe(first.source.sloid);
  if (popup.copyLinkRef !== null) {
    expect(popup.copyLinkRef, `${prefix}Copy link ref mismatch`).toBe(first.source.sloid);
  }
  const coords = parseCoordsText(popup.rows.Coord);
  if (coords && first.source.lat != null && first.source.lon != null) {
    expect(Math.abs(coords.lat - first.source.lat), `${prefix}ATLAS lat drift`).toBeLessThan(0.00005);
    expect(Math.abs(coords.lon - first.source.lon), `${prefix}ATLAS lon drift`).toBeLessThan(0.00005);
  }
  const expectedDegree = lookupData.results.filter(
    (r) => r.stop_type === 'matched' && Boolean(r.osm),
  ).length;
  expect(popup.seeMatchesCount, `${prefix}See Matches degree mismatch`).toBe(expectedDegree);
}

/**
 * Dynamically discovers real topology samples (1:N, N:1, disused, sloid_identifier, unmatched)
 * from the running app via `/api/data` and `/api/problems/stats` (zero hardcoded stop IDs).
 */
export async function discoverTopologySamples(request, { bbox = SWISS_BBOX, limit = '3000' } = {}) {
  const params = new URLSearchParams({ ...bbox, limit: String(limit) });
  const [dataRes, statsRes] = await Promise.all([
    request.get(`/api/data?${params.toString()}`),
    request.get('/api/problems/stats'),
  ]);
  expect(dataRes.ok(), `GET /api/data failed with ${dataRes.status()}`).toBe(true);
  expect(statsRes.ok(), `GET /api/problems/stats failed with ${statsRes.status()}`).toBe(true);

  const rawData = await dataRes.json();
  const stops = Array.isArray(rawData) ? rawData : (rawData.stops || []);
  const problemStats = await statsRes.json();

  const matched = stops.filter((s) => s.stop_type === 'matched');
  const atlasUnmatched = stops.filter((s) => s.stop_type === 'atlas_unmatched');
  const osmUnmatched = stops.filter((s) => s.stop_type === 'osm_unmatched');
  const disused = stops.filter((s) => s.stop_type === 'osm_disused');
  const sloidIdentifier = matched.filter((s) => s.match_type === 'sloid_identifier');

  const bySloid = new Map();
  const byOsm = new Map();
  for (const row of matched) {
    if (row.sloid) {
      if (!bySloid.has(row.sloid)) bySloid.set(row.sloid, []);
      bySloid.get(row.sloid).push(row);
    }
    if (row.osm_node_id) {
      if (!byOsm.has(row.osm_node_id)) byOsm.set(row.osm_node_id, []);
      byOsm.get(row.osm_node_id).push(row);
    }
  }

  const oneToManyGroups = [];
  for (const [sloid, rows] of bySloid.entries()) {
    const distinctOsm = new Set(rows.map((r) => r.osm_node_id).filter(Boolean));
    if (distinctOsm.size >= 2) {
      oneToManyGroups.push({ sloid, rows });
    }
  }

  const manyToOneGroups = [];
  for (const [osmNodeId, rows] of byOsm.entries()) {
    const distinctSloids = new Set(rows.map((r) => r.sloid).filter(Boolean));
    if (distinctSloids.size >= 2) {
      manyToOneGroups.push({ osmNodeId, rows });
    }
  }

  // Prefer a 1:N group whose OSM nodes each have deg_osm === 1 (pure 1:N, not mixed M:N).
  const pureOneToMany =
    oneToManyGroups.find((g) => g.rows.every((r) => (byOsm.get(r.osm_node_id)?.length || 0) === 1)) ??
    oneToManyGroups[0] ??
    null;

  return {
    stops,
    matched,
    atlasUnmatched,
    osmUnmatched,
    disused,
    sloidIdentifier,
    oneToManyGroups,
    pureOneToMany,
    manyToOneGroup: manyToOneGroups[0] ?? null,
    problemStats,
  };
}

function getFlowShotsDir() {
  if (process.env.E2E_FLOW_SHOTS_DIR) {
    return resolve(process.env.E2E_FLOW_SHOTS_DIR);
  }
  return resolve(getTraceDir(), '..', 'flow-shots');
}

/**
 * Deterministically samples up to `count` items from `items` using a seeded Mulberry32 PRNG
 * so multi-case verification sweeps explore varied cases without introducing CI flakiness.
 */
export function sampleDeterministic(items, count, seed = 20261223) {
  const pool = Array.isArray(items) ? items.slice() : [];
  if (pool.length <= count) return pool;
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

/**
 * Wraps a canonical story workflow with trace headers, plain-English metadata, per-step screenshots,
 * and Chromium V8 JS coverage capture when `E2E_TRACE=1`.
 */
export async function withWorkflowTrace(page, testInfo, workflowId, workflowTitle, fn, meta = {}) {
  if (!isTracingEnabled()) {
    return fn();
  }

  const traceDir = getTraceDir();
  const covDir = join(traceDir, 'v8-coverage');
  mkdirSync(covDir, { recursive: true });

  const baseUrl = testInfo?.project?.use?.baseURL || process.env.BASE_URL || 'http://localhost:5001';
  const origin = new URL(baseUrl).origin;
  const ctx = {
    workflowId,
    workflowTitle,
    workflowSummary: meta.summary || null,
    workflowInvariants: Array.isArray(meta.invariants) ? meta.invariants : [],
    captureShots: !String(testInfo?.project?.name || '').includes('mobile'),
    traceDir,
    origin,
    currentRequests: null,
  };
  activeTraces.set(page, ctx);

  const onResponse = (response) => {
    if (!ctx.currentRequests) return;
    const url = response.url();
    if (!url.startsWith(origin)) return;
    let pathname = '';
    try {
      pathname = new URL(url).pathname;
    } catch {
      return;
    }
    if (pathname.startsWith('/static/') || pathname === '/favicon.ico') return;
    ctx.currentRequests.push({
      method: response.request().method(),
      path: pathname,
      status: response.status(),
    });
  };

  page.on('response', onResponse);
  await page.setExtraHTTPHeaders({
    'X-E2E-Workflow': workflowId,
    'X-E2E-Step': `${workflowId}.0`,
  });

  const captureCoverage =
    Boolean(testInfo?.project?.name?.startsWith('chromium')) &&
    Boolean(page.coverage && typeof page.coverage.startJSCoverage === 'function');

  if (captureCoverage) {
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
  }

  try {
    return await fn();
  } finally {
    page.off('response', onResponse);
    activeTraces.delete(page);

    if (captureCoverage) {
      try {
        const entries = await page.coverage.stopJSCoverage();
        const outPath = join(covDir, `${workflowId}.json`);
        let mergedEntries = entries;
        if (existsSync(outPath)) {
          try {
            const existing = JSON.parse(readFileSync(outPath, 'utf8'));
            if (Array.isArray(existing?.entries)) {
              mergedEntries = existing.entries.concat(entries);
            }
          } catch {
            // Replace unreadable partial file cleanly.
          }
        }
        writeFileSync(
          outPath,
          JSON.stringify({ workflow: workflowId, entries: mergedEntries }),
          'utf8',
        );
      } catch {
        // Page may already be closed if a test threw early.
      }
    }
  }
}

/**
 * Wraps a multi-case verification sweep (smoke loop or randomized invariant sweep):
 * captures full V8 JS + backend coverage for the 4-quadrant matrix while logging a compact
 * `sweep_summary` record instead of adding a sprawling diagram to the Data Flow stories.
 */
export async function withVerificationSweep(page, testInfo, sweepId, sweepTitle, fn, meta = {}) {
  let casesChecked = typeof meta.casesChecked === 'number' ? meta.casesChecked : 0;
  const recordCases = (count) => {
    if (typeof count === 'number' && Number.isFinite(count)) {
      casesChecked = count;
    }
  };

  if (!isTracingEnabled()) {
    return fn({ recordCases });
  }

  const traceDir = getTraceDir();
  let status = 'pass';
  try {
    return await withWorkflowTrace(page, testInfo, sweepId, sweepTitle, () => fn({ recordCases }), {
      summary: meta.summary,
    });
  } catch (err) {
    status = 'fail';
    throw err;
  } finally {
    mkdirSync(traceDir, { recursive: true });
    const record = {
      kind: 'sweep_summary',
      role: 'sweep',
      workflow: sweepId,
      title: sweepTitle,
      summary: meta.summary || null,
      backs_workflow: meta.backsWorkflow || null,
      cases_checked: casesChecked > 0 ? casesChecked : null,
      status,
    };
    appendFileSync(
      join(traceDir, `e2e_trace.playwright.${process.pid}.jsonl`),
      `${JSON.stringify(record)}\n`,
      'utf8',
    );
  }
}

/**
 * Executes a named workflow step; when `E2E_TRACE=1`, tags backend requests with
 * `X-E2E-Workflow` + `X-E2E-Step`, captures a lightweight step JPEG screenshot, and
 * appends a `ui_step` record to the Playwright JSONL trace.
 */
export async function workflowStep(page, workflowId, stepId, label, fn, opts = {}) {
  if (!isTracingEnabled()) {
    return test.step(label, fn);
  }

  return test.step(`[${stepId}] ${label}`, async () => {
    const ctx = activeTraces.get(page);
    const stepRequests = [];
    if (ctx) {
      ctx.currentRequests = stepRequests;
    }
    await page.setExtraHTTPHeaders({
      'X-E2E-Workflow': workflowId,
      'X-E2E-Step': stepId,
    });

    let failed = false;
    try {
      return await fn();
    } catch (err) {
      failed = true;
      throw err;
    } finally {
      let pathname = '';
      try {
        const parsed = new URL(page.url());
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          pathname = parsed.pathname;
        }
      } catch {
        pathname = '';
      }

      let screenshotFile = null;
      const shouldShot =
        !failed &&
        opts.screenshot !== false &&
        Boolean(ctx?.captureShots) &&
        !workflowId.toUpperCase().startsWith('SWEEP') &&
        Boolean(pathname);
      if (shouldShot) {
        try {
          await page
            .evaluate(
              (timeoutMs) => {
                const tiles = Array.from(document.querySelectorAll('img.leaflet-tile'));
                if (tiles.length === 0) return;
                return Promise.race([
                  Promise.all(
                    tiles.map((img) =>
                      img.complete
                        ? Promise.resolve()
                        : new Promise((done) => {
                            img.addEventListener('load', done, { once: true });
                            img.addEventListener('error', done, { once: true });
                          }),
                    ),
                  ).then(() => new Promise((done) => setTimeout(done, 180))),
                  new Promise((done) => setTimeout(done, timeoutMs)),
                ]);
              },
              OSM_TILE_TIMEOUT_MS,
            )
            .catch(() => {});
          const shotsDir = getFlowShotsDir();
          mkdirSync(shotsDir, { recursive: true });
          const safeName = `${stepId.replace(/[^A-Za-z0-9._-]/g, '_')}.jpg`;
          await page.screenshot({
            path: join(shotsDir, safeName),
            type: 'jpeg',
            quality: 74,
          });
          screenshotFile = safeName;
        } catch {
          // Never fail a workflow if the browser page closed before screenshot capture.
        }
      }

      const traceDir = ctx?.traceDir || getTraceDir();
      mkdirSync(traceDir, { recursive: true });
      const record = {
        kind: 'ui_step',
        workflow: workflowId,
        workflow_title: ctx?.workflowTitle || workflowId,
        workflow_summary: ctx?.workflowSummary || null,
        workflow_invariants: ctx?.workflowInvariants || [],
        step: stepId,
        label,
        summary: opts.summary || null,
        screenshot: screenshotFile,
        page: pathname,
        requests: stepRequests,
      };
      appendFileSync(
        join(traceDir, `e2e_trace.playwright.${process.pid}.jsonl`),
        `${JSON.stringify(record)}\n`,
        'utf8',
      );
      if (ctx && ctx.currentRequests === stepRequests) {
        ctx.currentRequests = null;
      }
    }
  });
}
