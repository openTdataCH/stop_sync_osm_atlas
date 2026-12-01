import { expect } from '@playwright/test';

// 1x1 transparent PNG so Leaflet external tile requests resolve cleanly offline
// without polluting console.error or slowing down tests.
const TRANSPARENT_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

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

  await page.route('**/*', (route) => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) {
      return route.continue();
    }
    if (req.resourceType() === 'image') {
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
 * Checks universal geometric invariants in the live browser layout engine:
 * 1. Zero horizontal page overflow (body.scrollWidth <= innerWidth)
 * 2. Zero viewport bleed outside intentional horizontal scrollers / Leaflet panes
 * 3. Zero silent horizontal clipping inside overflow-x: hidden|clip containers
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
}
