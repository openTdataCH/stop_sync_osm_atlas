/**
 * Area rectangle filter modal and map outline for the Problems page.
 *
 * "Area" opens a dialog with a map: two clicks set opposite corners of a
 * rectangle (between them it follows the pointer; dragging still moves the
 * map). Applying keeps the problems whose ATLAS or OSM position lies inside,
 * sent to `/api/problems` as `bbox=west,south,east,north`.
 */
import type * as Leaflet from 'leaflet';
import type { BootstrapModalInstance } from '../../types/vendor';
import { createMapCore, type MapCoreInstance } from '../components/map-core';
import { createBaseTileLayers, getLeaflet } from '../components/map-shared';
import { AppConstants } from '../shared/constants';
import { byId } from '../shared/dom';
import type { AreaBounds } from './problems-state';

export type BoundsLike = Pick<
  Leaflet.LatLngBounds,
  'getWest' | 'getSouth' | 'getEast' | 'getNorth'
>;

interface AreaPickerState {
  modal: BootstrapModalInstance;
  mapCore: MapCoreInstance<never>;
  map: Leaflet.Map;
  listeners: AbortController;
  rectangle: Leaflet.Rectangle | null;
  corner: Leaflet.LatLng | null;
  pending: Leaflet.LatLngBounds | null;
  applied: AreaBounds | null;
  onApply: ((area: AreaBounds | null) => void) | null;
  view: Leaflet.LatLngBounds | null;
}

const color = (): string => AppConstants.COLORS.ATLAS_MATCHED;
const outlineStyle = (): Leaflet.PathOptions => ({
  color: color(),
  weight: 2,
  dashArray: '6,4',
  fill: false,
  interactive: false,
});
const drawStyle = (): Leaflet.PathOptions => ({
  color: color(),
  weight: 2,
  fillOpacity: 0.08,
  interactive: false,
});

let picker: AreaPickerState | null = null;
let outline: Leaflet.Rectangle | null = null;

// [west, south, east, north], rounded to about one metre.
export function boundsToArea(bounds: BoundsLike): AreaBounds {
  const round = (value: number): number => Math.round(value * 1e5) / 1e5;
  return [
    round(bounds.getWest()),
    round(bounds.getSouth()),
    round(bounds.getEast()),
    round(bounds.getNorth()),
  ];
}

function areaToBounds(area: AreaBounds): Leaflet.LatLngBounds {
  return getLeaflet().latLngBounds([area[1], area[0]], [area[3], area[2]]);
}

// "west,south,east,north" to an area, or null when it is not one.
export function parseArea(text: string | null | undefined): AreaBounds | null {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const parts = raw.split(',');
  if (parts.length !== 4) return null;
  const values = parts.map((part) => (part.trim() === '' ? NaN : Number(part)));
  if (values.some((value) => !Number.isFinite(value))) return null;
  const west = values[0]!;
  const south = values[1]!;
  const east = values[2]!;
  const north = values[3]!;
  const valid =
    -180 <= west && west < east && east <= 180 && -90 <= south && south < north && north <= 90;
  return valid ? [west, south, east, north] : null;
}

export function formatArea(area: AreaBounds | null | undefined): string {
  return area ? area.join(',') : '';
}

// Apply filters by the drawn rectangle; with none, it removes the applied
// area, and does nothing when there is no area to remove.
function refreshButtons(): void {
  if (!picker) return;
  const apply = byId<HTMLButtonElement>('areaApplyBtn');
  const clear = byId<HTMLButtonElement>('areaClearBtn');
  const removing = !picker.pending && Boolean(picker.applied);
  if (apply) {
    apply.disabled = !picker.pending && !removing;
    apply.textContent = removing ? 'Show all problems' : 'Filter problems in this area';
  }
  if (clear) {
    clear.disabled = !picker.rectangle;
  }
}

function setPending(bounds: Leaflet.LatLngBounds | null): void {
  if (!picker) return;
  picker.pending = bounds;
  refreshButtons();
}

function clearSelection(): void {
  if (!picker) return;
  if (picker.rectangle) {
    picker.rectangle.remove();
  }
  picker.rectangle = null;
  picker.corner = null;
  setPending(null);
}

function startRectangle(latlng: Leaflet.LatLng): void {
  if (!picker) return;
  if (picker.rectangle) {
    picker.rectangle.remove();
  }
  const leaflet = getLeaflet();
  picker.corner = latlng;
  picker.rectangle = leaflet
    .rectangle(leaflet.latLngBounds(latlng, latlng), drawStyle())
    .addTo(picker.map);
  setPending(null);
}

function finishRectangle(latlng: Leaflet.LatLng): void {
  if (!picker || !picker.corner || !picker.rectangle) return;
  const bounds = getLeaflet().latLngBounds(picker.corner, latlng);
  picker.corner = null;
  if (bounds.getWest() === bounds.getEast() || bounds.getSouth() === bounds.getNorth()) {
    clearSelection();
    return;
  }
  picker.rectangle.setBounds(bounds);
  setPending(bounds);
}

function onMapClick(event: Leaflet.LeafletMouseEvent): void {
  if (!picker) return;
  if (picker.corner) {
    finishRectangle(event.latlng);
  } else {
    startRectangle(event.latlng);
  }
}

function onMouseMove(event: Leaflet.LeafletMouseEvent): void {
  if (!picker || !picker.corner || !picker.rectangle) return;
  picker.rectangle.setBounds(getLeaflet().latLngBounds(picker.corner, event.latlng));
}

function createPicker(): AreaPickerState | null {
  const modalElement = byId('areaModal');
  const modalApi = window.bootstrap?.Modal;
  if (!modalElement || !modalApi) return null;

  const mapCore = createMapCore({
    container: 'areaMap',
    view: {
      center: AppConstants.MAP.DEFAULT_CENTER,
      zoom: AppConstants.MAP.DEFAULT_ZOOM,
    },
    mapOptions: {
      maxZoom: AppConstants.MAP.MAX_ZOOM,
      doubleClickZoom: false,
    },
    baseLayers: () => createBaseTileLayers(),
    defaultBaseLayer: 'OpenStreetMap',
  });

  const map = mapCore.map;
  const listeners = new AbortController();
  const listen = { signal: listeners.signal };

  picker = {
    modal: modalApi.getOrCreateInstance(modalElement),
    mapCore,
    map,
    listeners,
    rectangle: null,
    corner: null,
    pending: null,
    applied: null,
    onApply: null,
    view: null,
  };

  map.on('click', onMapClick);
  map.on('mousemove', onMouseMove);

  // The map has its size only once the dialog is shown: set the view then.
  modalElement.addEventListener(
    'shown.bs.modal',
    () => {
      if (!picker) return;
      picker.mapCore.invalidateSize();
      if (picker.rectangle) {
        picker.map.fitBounds(picker.rectangle.getBounds(), { padding: [30, 30] });
      } else if (picker.view) {
        picker.map.fitBounds(picker.view);
      }
    },
    listen,
  );

  const applyBtn = byId<HTMLButtonElement>('areaApplyBtn');
  if (applyBtn) {
    applyBtn.addEventListener(
      'click',
      () => {
        if (!picker || (!picker.pending && !picker.applied)) return;
        const callback = picker.onApply;
        const nextArea = picker.pending ? boundsToArea(picker.pending) : null;
        picker.modal.hide();
        callback?.(nextArea);
      },
      listen,
    );
  }

  const clearBtn = byId<HTMLButtonElement>('areaClearBtn');
  if (clearBtn) {
    clearBtn.addEventListener('click', clearSelection, listen);
  }

  return picker;
}

/**
 * Opens the dialog on the current area, or on the given view without one.
 * `onApply(area)` receives `[west, south, east, north]`, or `null` to remove it.
 */
export function open(
  area: AreaBounds | null,
  view: Leaflet.LatLngBounds | null,
  onApply: (area: AreaBounds | null) => void,
): void {
  if (!picker) {
    createPicker();
  }
  if (!picker) return;

  picker.onApply = onApply;
  picker.applied = area;
  clearSelection();
  if (area) {
    const bounds = areaToBounds(area);
    picker.rectangle = getLeaflet().rectangle(bounds, drawStyle()).addTo(picker.map);
    setPending(bounds);
  }
  picker.view = view;
  picker.modal.show();
}

// The dashed outline of the area on the Problems map; none without an area.
export function showOutline(map: Leaflet.Map | null | undefined, area: AreaBounds | null): void {
  if (outline) {
    outline.remove();
    outline = null;
  }
  if (map && area) {
    outline = getLeaflet().rectangle(areaToBounds(area), outlineStyle()).addTo(map);
  }
}

/**
 * Clean up the area outline, modal listeners, and area picker map instance.
 */
export function destroy(): void {
  if (outline) {
    outline.remove();
    outline = null;
  }
  if (!picker) return;

  const current = picker;
  picker = null;

  if (current.rectangle) {
    current.rectangle.remove();
  }
  if (typeof current.map.off === 'function') {
    current.map.off('click', onMapClick);
    current.map.off('mousemove', onMouseMove);
  }
  current.listeners.abort();
  if (typeof current.mapCore.destroy === 'function') {
    current.mapCore.destroy();
  }
}

export const ProblemsArea = Object.freeze({
  open,
  showOutline,
  parseArea,
  formatArea,
  boundsToArea,
  destroy,
});
