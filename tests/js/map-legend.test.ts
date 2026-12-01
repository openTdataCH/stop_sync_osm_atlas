import type * as Leaflet from 'leaflet';
import { AppConstants } from '../../frontend/src/shared/constants';
import {
  MapLegend,
  addMapLegend,
  legendContentHtml,
} from '../../frontend/src/components/map-legend';

describe('map legend', () => {
  let added: HTMLElement | null;
  let controlMock: jest.Mock;
  let previousLeaflet: typeof Leaflet | undefined;
  let previousMatchMedia: typeof window.matchMedia;

  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
    added = null;
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    previousLeaflet = holder.L;
    previousMatchMedia = window.matchMedia;

    controlMock = jest.fn((options: L.ControlOptions) => ({
      options,
      onAdd: undefined as ((map: L.Map) => HTMLElement) | undefined,
      addTo(map: L.Map) {
        added = this.onAdd!(map);
        document.body.appendChild(added);
        return this;
      },
    }));

    holder.L = {
      control: controlMock,
      DomUtil: {
        create: (tag: string, className: string) =>
          Object.assign(document.createElement(tag), { className }),
      },
      DomEvent: {
        disableClickPropagation: jest.fn(),
        disableScrollPropagation: jest.fn(),
      },
    } as unknown as typeof Leaflet;

    window.matchMedia = jest.fn(() => ({ matches: false })) as unknown as typeof window.matchMedia;
  });

  afterEach(() => {
    (globalThis as unknown as { L?: typeof Leaflet }).L = previousLeaflet;
    window.matchMedia = previousMatchMedia;
  });

  test('names the source, interpolates zoom constants, and explains colours, rings, lines and letters', () => {
    const html = legendContentHtml('City & Transit');

    expect(html).toContain('Matched City &amp; Transit stop');
    expect(html).toContain('OSM stop without City &amp; Transit match');
    expect(html).toContain('map-legend__marker--disused');
    expect(html).toContain('Parts of one OSM stop');
    expect(html).toContain(`zoom ${AppConstants.MAP.ZOOM_LINE_THRESHOLD}+`);
    expect(html).toContain(`zoom ${AppConstants.MAP.ZOOM_OSM_GROUP_LINE_THRESHOLD}+`);
    expect(html).toContain(`From zoom ${AppConstants.MAP.LABEL_ICON_MIN_ZOOM} letters mark:`);
    expect(html).toContain('<b>D</b> City &amp; Transit duplicate');
  });

  test('opens on a first visit to a wide screen and remembers when it is closed', () => {
    const mockMap = {} as L.Map;
    MapLegend.add(mockMap, { sourceLabel: 'ATLAS' });
    expect(controlMock).toHaveBeenCalledWith({ position: 'bottomleft' });
    expect(added!.classList.contains('is-open')).toBe(true);

    const toggle = added!.querySelector<HTMLButtonElement>('.map-legend__toggle')!;
    toggle.click();
    expect(added!.classList.contains('is-open')).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    addMapLegend(mockMap, { sourceLabel: 'ATLAS' });
    expect(added!.classList.contains('is-open')).toBe(false);
  });

  test('starts closed on a narrow screen', () => {
    window.matchMedia = jest.fn(() => ({ matches: true })) as unknown as typeof window.matchMedia;
    MapLegend.add({} as L.Map, {});

    expect(added!.classList.contains('is-open')).toBe(false);
  });

  test('assigns unique body IDs when multiple legends exist in the DOM', () => {
    const mockMap = {} as L.Map;
    addMapLegend(mockMap, { sourceLabel: 'ATLAS' });
    const firstBody = added!.querySelector('.map-legend__body');
    const firstToggle = added!.querySelector('.map-legend__toggle');

    addMapLegend(mockMap, { sourceLabel: 'ATLAS' });
    const secondBody = added!.querySelector('.map-legend__body');
    const secondToggle = added!.querySelector('.map-legend__toggle');

    expect(firstBody?.id).toBe('mapLegendBody');
    expect(firstToggle?.getAttribute('aria-controls')).toBe('mapLegendBody');
    expect(secondBody?.id).toBe('mapLegendBody-2');
    expect(secondToggle?.getAttribute('aria-controls')).toBe('mapLegendBody-2');
  });
});
