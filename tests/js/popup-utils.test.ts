import {
  createCollapsible,
  createFilterLink,
  formatAtlasRouteList,
  formatRouteList,
  normalizeRoutes,
  PopupUtils,
  toggleCollapsible,
} from '../../frontend/src/components/popup-utils';
import { generateSingleAtlasBubbleHtml } from '../../frontend/src/components/popup-renderer';

describe('PopupUtils route formatting and controls', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  test('does not duplicate route id when route name equals route id', () => {
    const html = formatRouteList([
      {
        route_id: '91-14-E-j26-1',
        route_name: '91-14-E-j26-1',
        direction_id: '1',
      },
    ]);

    expect(html).toContain('91-14-E-j26-1');
    expect(html).not.toContain('(ID:');
    expect(html).toContain('Dir: 1');
    expect(html).not.toContain('onclick=');
  });

  test('shows route name with id once when name differs', () => {
    const html = formatRouteList([
      {
        route_id: '91-14-E-j26-1',
        route_name: 'Route 14E',
        direction_id: '1',
      },
    ]);

    expect(html).toContain('Route 14E');
    expect(html).toContain('(ID:');
    expect(html).toContain('91-14-E-j26-1');
  });

  test('atlas route list emits declarative route filter link without inline onclick or filter icon', () => {
    const html = formatAtlasRouteList([
      {
        route_id: '91-14-E-j26-1',
        route_name_short: '14',
        direction_id: '1',
      },
    ]);

    expect(html).toContain('14');
    expect(html).toContain('(ID:');
    expect(html).toContain('91-14-E-j26-1');
    expect(html).toContain('data-popup-action="filter-route"');
    expect(html).toContain('data-route-id="91-14-E-j26-1"');
    expect(html).toContain('data-route-directions="1"');
    expect(html).not.toContain('onclick=');
    expect(html).not.toContain('fa-filter');
  });

  test('atlas route list does not duplicate id when name equals id', () => {
    const html = formatAtlasRouteList([
      {
        route_id: '91-3-J-j26-1',
        route_name_short: '91-3-J-j26-1',
        direction_id: '0',
      },
    ]);

    expect(html).toContain('91-3-J-j26-1');
    expect(html).not.toContain('(ID:');
    expect(html).not.toContain('fa-filter');
    expect(html).toContain('Dir: 0');
  });

  test('escapes untrusted route names, route IDs, collapsible titles, and filter links', () => {
    const routeHtml = formatRouteList([
      {
        route_id: 'r"1<x>',
        route_name: '<script>alert(1)</script>',
        direction_id: '0',
      },
    ]);
    expect(routeHtml).not.toContain('<script>');
    expect(routeHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(routeHtml).toContain('data-route-id="r&quot;1&lt;x&gt;"');

    const filterHtml = createFilterLink('850"7000', 'station', '<b>Bern</b>');
    expect(filterHtml).toContain('data-popup-action="add-filter"');
    expect(filterHtml).toContain('data-filter-value="850&quot;7000"');
    expect(filterHtml).toContain('&lt;b&gt;Bern&lt;/b&gt;');
    expect(filterHtml).not.toContain('onclick=');

    const disabledFilter = createFilterLink('<b>raw</b>', 'station', null, {
      enableFilterLink: false,
    });
    expect(disabledFilter).toBe('&lt;b&gt;raw&lt;/b&gt;');
  });

  test('collapsible route controls expose deterministic IDs, E2E selector class, and aria state', () => {
    const first = createCollapsible('Routes <1>', '<ul><li>14</li></ul>');
    const second = createCollapsible('Tags', '<table></table>');
    document.body.innerHTML = first.buttonHtml + first.panelHtml;

    const button = document.querySelector<HTMLButtonElement>('.popup-routes-btn')!;
    const controlsId = button.getAttribute('aria-controls')!;
    const panel = document.getElementById(controlsId)!;

    expect(button.classList.contains('collapsible-header')).toBe(true);
    expect(button.dataset.popupAction).toBe('toggle-collapsible');
    expect(button.dataset.targetId).toBe(controlsId);
    expect(button.innerHTML).not.toContain('onclick=');
    expect(button.innerHTML).toContain('Routes &lt;1&gt;');
    expect(first.buttonHtml).not.toBe(second.buttonHtml);

    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(panel.getAttribute('aria-hidden')).toBe('true');

    toggleCollapsible(panel.id);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(panel.getAttribute('aria-hidden')).toBe('false');

    expect(normalizeRoutes('[{"route_id":"1"}]')).toEqual([{ route_id: '1' }]);
    expect(normalizeRoutes('not-json')).toEqual([]);
    expect(PopupUtils.toggleCollapsible).toBe(toggleCollapsible);
  });
});

describe('ATLAS stop popup', () => {
  test('links to the service point in ATLAS by its UIC number, when it has one', () => {
    const stop = { sloid: 'ch:1:sloid:3000:501:33', atlas_lat: 47.4, atlas_lon: 8.5 };
    expect(generateSingleAtlasBubbleHtml({ ...stop, uic_ref: '8503000' }, true)).toContain(
      'https://atlas.app.sbb.ch/service-point-directory/service-points/8503000/traffic-point-elements',
    );
    expect(generateSingleAtlasBubbleHtml(stop, true)).not.toContain('atlas.app.sbb.ch');
  });
});
