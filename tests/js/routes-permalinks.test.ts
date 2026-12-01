import { initRoutesPage, type RoutesPageController } from '../../frontend/src/pages/routes';
import { Permalinks } from '../../frontend/src/shared/permalinks';
import * as Utils from '../../frontend/src/shared/utils';

const MATCHED_ATLAS = '91-10-A-j26-1:0:Zürich HB';

function panel(attributes: string, label: string): string {
  return `
        <details class="route-card__panel route-card__panel--map" ${attributes}>
          <summary>${label}</summary>
          <div class="route-card__panel-content">
            <div class="route-card__panel-actions">
              <button type="button" class="route-copy-link"><i class="fas fa-link"></i> Copy link</button>
            </div>
          </div>
        </details>`;
}

function toggle(details: HTMLDetailsElement, open: boolean): void {
  details.open = open;
  details.dispatchEvent(new Event('toggle'));
}

describe('Routes variant permalinks', () => {
  let controller: RoutesPageController | null = null;
  let originalScrollIntoView: typeof Element.prototype.scrollIntoView;
  let scrollIntoViewMock: jest.Mock;

  beforeEach(() => {
    originalScrollIntoView = Element.prototype.scrollIntoView;
    scrollIntoViewMock = jest.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;
  });

  afterEach(() => {
    controller?.destroy();
    controller = null;
    Element.prototype.scrollIntoView = originalScrollIntoView;
    history.replaceState(null, '', '/');
    jest.useRealTimers();
  });

  function openPage(url: string): HTMLDetailsElement[] {
    controller?.destroy();
    history.replaceState(null, '', url);
    document.body.innerHTML = [
      panel(`data-gtfs-variant="${MATCHED_ATLAS}" data-osm-variant="2169538"`, 'matched'),
      panel('data-gtfs-variant="91-10-A-j26-1:1:Selnau"', 'unmatched ATLAS'),
      panel('data-osm-variant="999"', 'unmatched OSM'),
      '<details class="route-card__panel route-card__panel--map"><summary>no ids</summary></details>',
      `<script type="application/json" id="routesPageConfig">${JSON.stringify({
        selectedAtlasOperators: [],
        selectedOsmOperators: [],
        baseUrl: '/routes',
      })}</script>`,
    ].join('');
    controller = initRoutesPage();
    return Array.from(document.querySelectorAll<HTMLDetailsElement>('details'));
  }

  test('a linked variant is opened and scrolled into view', () => {
    const [, , osmOnly] = openPage('/routes?page=2&osm_variant=999');

    expect(osmOnly!.open).toBe(true);
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: 'start' });
    toggle(osmOnly!, true);
    expect(window.location.search).toBe('?page=2&osm_variant=999');
  });

  test('a matched variant needs both identifiers to match', () => {
    const [matched] = openPage(
      `/routes?gtfs_variant=${encodeURIComponent(MATCHED_ATLAS)}&osm_variant=2169538`,
    );
    expect(matched!.open).toBe(true);
  });

  test('the URL names the most recently opened variant, encoded as the server does', () => {
    const [matched, atlasOnly] = openPage('/routes?per_page=20&matched=unmatched&q=10');
    const length = history.length;

    toggle(atlasOnly!, true);
    expect(window.location.search).toBe(
      '?per_page=20&matched=unmatched&q=10&gtfs_variant=91-10-A-j26-1%3A1%3ASelnau',
    );
    toggle(matched!, true);
    expect(window.location.search).toBe(
      '?per_page=20&matched=unmatched&q=10&gtfs_variant=91-10-A-j26-1%3A0%3AZ%C3%BCrich+HB&osm_variant=2169538',
    );
    toggle(matched!, false);
    expect(window.location.search).toBe(
      '?per_page=20&matched=unmatched&q=10&gtfs_variant=91-10-A-j26-1%3A1%3ASelnau',
    );
    toggle(atlasOnly!, false);
    expect(window.location.search).toBe('?per_page=20&matched=unmatched&q=10');
    expect(history.length).toBe(length);
  });

  test('a variant that is not on the page is dropped from the URL with a notice', () => {
    const message = jest.spyOn(Utils, 'showTemporaryMessage').mockImplementation(() => {});
    try {
      const panels = openPage('/routes?page=3&osm_variant=123');

      expect(panels.some((details) => details.open)).toBe(false);
      expect(window.location.search).toBe('?page=3');
      expect(message).toHaveBeenCalledWith(
        expect.stringContaining('not in this list'),
        'warning',
        6000,
      );
    } finally {
      message.mockRestore();
    }
  });

  test('Copy link copies the page address naming that variant', async () => {
    const writeText = jest.fn(() => Promise.resolve());
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    jest.useFakeTimers();
    try {
      const [, , osmOnly] = openPage('/routes/non-gtfs?page=2');

      osmOnly!.querySelector<HTMLButtonElement>('.route-copy-link')!.click();
      await Promise.resolve();
      await Promise.resolve();

      expect(writeText).toHaveBeenCalledWith(
        'http://localhost/routes/non-gtfs?page=2&osm_variant=999',
      );
      expect(osmOnly!.querySelector('.route-copy-link')!.textContent!.trim()).toBe('Copied');
    } finally {
      if (originalClipboard) {
        Object.defineProperty(navigator, 'clipboard', originalClipboard);
      } else {
        Object.defineProperty(navigator, 'clipboard', {
          value: undefined,
          configurable: true,
        });
      }
      Permalinks.cancelCopyFeedback();
      jest.useRealTimers();
    }
  });
});
