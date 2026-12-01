import type * as Leaflet from 'leaflet';
import * as MapCoreModule from '../../frontend/src/components/map-core';
import * as MapSharedModule from '../../frontend/src/components/map-shared';
import { ProblemsArea, type BoundsLike } from '../../frontend/src/pages/problems-area';

interface LatLngPoint {
  lat: number;
  lng: number;
}

function makeBounds(a: LatLngPoint, b: LatLngPoint): BoundsLike {
  return {
    getWest: () => Math.min(a.lng, b.lng),
    getEast: () => Math.max(a.lng, b.lng),
    getSouth: () => Math.min(a.lat, b.lat),
    getNorth: () => Math.max(a.lat, b.lat),
  };
}

describe('Problems area filter', () => {
  let previousLeaflet: typeof Leaflet | undefined;

  beforeEach(() => {
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    previousLeaflet = holder.L;
  });

  afterEach(() => {
    ProblemsArea.destroy();
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    if (previousLeaflet !== undefined) {
      holder.L = previousLeaflet;
    } else {
      delete holder.L;
    }
    delete window.bootstrap;
    document.body.innerHTML = '';
    jest.restoreAllMocks();
  });

  test('an area is west,south,east,north, rounded to about a metre', () => {
    const bounds: BoundsLike = {
      getWest: () => 7.3000004,
      getSouth: () => 46.912345678,
      getEast: () => 7.5,
      getNorth: () => 47,
    };
    const area = ProblemsArea.boundsToArea(bounds);

    expect(area).toEqual([7.3, 46.91235, 7.5, 47]);
    expect(ProblemsArea.formatArea(area)).toBe('7.3,46.91235,7.5,47');
    expect(ProblemsArea.formatArea(null)).toBe('');
    expect(ProblemsArea.parseArea('7.3,46.91235,7.5,47')).toEqual(area);
  });

  test.each([
    '',
    '7.3,46.9,7.5',
    '7.5,46.9,7.3,47',
    '7.3,47,7.5,46.9',
    'a,b,c,d',
    '7.3,46.9,7.5,91',
  ])('%p is not an area', (text) => {
    expect(ProblemsArea.parseArea(text)).toBeNull();
  });

  test('the Problems map shows the area as an outline, and none without one', () => {
    const added: Array<{ bounds: unknown; style: unknown }> = [];
    const removed = jest.fn();
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    holder.L = {
      latLngBounds: (a: unknown, b: unknown) => [a, b],
      rectangle: jest.fn((bounds: unknown, style: unknown) => {
        const rect = {
          bounds,
          style,
          addTo() {
            added.push({ bounds, style });
            return rect;
          },
          remove: removed,
        };
        return rect;
      }),
    } as unknown as typeof Leaflet;

    const fakeMap = {} as Leaflet.Map;
    ProblemsArea.showOutline(fakeMap, [7.3, 46.9, 7.5, 47]);
    expect(added[0]?.bounds).toEqual([
      [46.9, 7.3],
      [47, 7.5],
    ]);
    expect(added[0]?.style).toMatchObject({ dashArray: '6,4', fill: false, interactive: false });

    ProblemsArea.showOutline(fakeMap, null);
    expect(removed).toHaveBeenCalledTimes(1);
    expect(added).toHaveLength(1);
  });

  describe('the dialog', () => {
    let mapHandlers: Record<string, (event: { latlng: LatLngPoint }) => void>;
    let onApply: jest.Mock;
    let mapOff: jest.Mock;
    let mapCoreDestroy: jest.Mock;
    let rectRemove: jest.Mock;
    let modalShow: jest.Mock;
    let modalHide: jest.Mock;

    const apply = (): HTMLButtonElement =>
      document.getElementById('areaApplyBtn') as HTMLButtonElement;
    const clear = (): HTMLButtonElement =>
      document.getElementById('areaClearBtn') as HTMLButtonElement;
    const click = (latlng: LatLngPoint): void => {
      mapHandlers.click?.({ latlng });
    };

    beforeEach(() => {
      document.body.innerHTML = `
        <div id="areaModal"></div><div id="areaMap"></div>
        <button id="areaClearBtn"></button><button id="areaApplyBtn"></button>`;
      mapHandlers = {};
      onApply = jest.fn();
      mapOff = jest.fn((name: string) => {
        delete mapHandlers[name];
      });
      mapCoreDestroy = jest.fn();
      rectRemove = jest.fn();
      modalShow = jest.fn();
      modalHide = jest.fn();

      const holder = globalThis as unknown as { L?: typeof Leaflet };
      holder.L = {
        latLngBounds: (a: LatLngPoint | [number, number], b: LatLngPoint | [number, number]) =>
          Array.isArray(a) && Array.isArray(b)
            ? makeBounds({ lat: a[0], lng: a[1] }, { lat: b[0], lng: b[1] })
            : makeBounds(a as LatLngPoint, b as LatLngPoint),
        rectangle: jest.fn(() => {
          const rect = {
            addTo() {
              return rect;
            },
            remove: rectRemove,
            setBounds: jest.fn(),
            getBounds: jest.fn(),
          };
          return rect;
        }),
      } as unknown as typeof Leaflet;

      jest
        .spyOn(MapSharedModule, 'createBaseTileLayers')
        .mockReturnValue({} as unknown as MapSharedModule.BaseTileLayers);
      jest.spyOn(MapCoreModule, 'createMapCore').mockReturnValue({
        map: {
          on: (name: string, fn: (event: { latlng: LatLngPoint }) => void) => {
            mapHandlers[name] = fn;
          },
          off: mapOff,
          fitBounds: jest.fn(),
        } as unknown as Leaflet.Map,
        layers: {} as Record<never, Leaflet.LayerGroup>,
        baseLayers: {},
        controls: {},
        invalidateSize: jest.fn(),
        destroy: mapCoreDestroy,
      });

      window.bootstrap = {
        Modal: {
          getInstance: jest.fn(() => null),
          getOrCreateInstance: jest.fn(() => ({ show: modalShow, hide: modalHide })),
        },
      };
    });

    test('without an area, apply waits for a rectangle and clearing wipes it', () => {
      ProblemsArea.open(null, null, onApply);
      expect(modalShow).toHaveBeenCalledTimes(1);
      expect(apply().disabled).toBe(true);
      expect(apply().textContent).toBe('Filter problems in this area');
      expect(clear().disabled).toBe(true);

      click({ lat: 46.9, lng: 7.3 });
      expect(clear().disabled).toBe(false);
      expect(apply().disabled).toBe(true);
      click({ lat: 47, lng: 7.5 });
      expect(apply().disabled).toBe(false);

      clear().click();
      expect(apply().disabled).toBe(true);
      expect(clear().disabled).toBe(true);

      click({ lat: 46.9, lng: 7.3 });
      click({ lat: 47, lng: 7.5 });
      apply().click();
      expect(modalHide).toHaveBeenCalledTimes(1);
      expect(onApply).toHaveBeenCalledWith([7.3, 46.9, 7.5, 47]);
    });

    test('with an area applied, clearing the selection turns apply into removing it', () => {
      ProblemsArea.open([7.3, 46.9, 7.5, 47], null, onApply);
      expect(apply().disabled).toBe(false);
      expect(clear().disabled).toBe(false);

      clear().click();
      expect(apply().disabled).toBe(false);
      expect(apply().textContent).toBe('Show all problems');

      apply().click();
      expect(onApply).toHaveBeenCalledWith(null);
    });

    test('destroy cleans up the MapCore handle, map listeners, rectangle, and outline', () => {
      const fakeMap = {} as Leaflet.Map;
      ProblemsArea.showOutline(fakeMap, [7.3, 46.9, 7.5, 47]);
      ProblemsArea.open([7.3, 46.9, 7.5, 47], null, onApply);

      ProblemsArea.destroy();

      expect(mapCoreDestroy).toHaveBeenCalledTimes(1);
      expect(mapOff).toHaveBeenCalledWith('click', expect.any(Function));
      expect(mapOff).toHaveBeenCalledWith('mousemove', expect.any(Function));
      expect(rectRemove).toHaveBeenCalledTimes(2); // outline + picker rectangle

      // Button listeners were aborted, so clicking Apply after destroy does nothing.
      apply().click();
      expect(onApply).not.toHaveBeenCalled();
    });
  });
});
