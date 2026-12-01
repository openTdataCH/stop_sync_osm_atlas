/**
 * The main map's legend: what the marker colours, rings, letters and lines mean.
 * A Leaflet control above the layer switcher. It opens on a first visit on a
 * wide screen, then stays as the viewer left it.
 * See documentation/2.1 Map data loading and rendering.md#legend.
 */
import { AppConstants } from '../shared/constants';
import { escapeHtml, isMobileViewport } from '../shared/utils';
import { getLeaflet } from './map-shared';

const STORAGE_KEY = 'mapLegendOpen';
const BASE_BODY_ID = 'mapLegendBody';

export interface MapLegendOptions {
  sourceLabel?: string;
  position?: L.ControlPosition;
}

function readOpen(fallback: boolean): boolean {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored === null ? fallback : stored === '1';
  } catch {
    return fallback;
  }
}

function writeOpen(open: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, open ? '1' : '0');
  } catch {
    // Private windows may refuse storage; the legend still works.
  }
}

function allocateBodyId(): string {
  if (!document.getElementById(BASE_BODY_ID)) {
    return BASE_BODY_ID;
  }
  let suffix = 2;
  while (document.getElementById(`${BASE_BODY_ID}-${suffix}`)) {
    suffix += 1;
  }
  return `${BASE_BODY_ID}-${suffix}`;
}

function markerSwatch(kind: string, letter?: string): string {
  return (
    `<svg class="map-legend__marker map-legend__marker--${kind}" viewBox="0 0 16 16" aria-hidden="true">` +
    '<circle cx="8" cy="8" r="6"/>' +
    (letter ? `<text x="8" y="11">${letter}</text>` : '') +
    '</svg>'
  );
}

function lineSwatch(kind: string): string {
  return (
    `<svg class="map-legend__line map-legend__line--${kind}" viewBox="0 0 24 16" aria-hidden="true">` +
    '<line x1="2" y1="8" x2="22" y2="8"/></svg>'
  );
}

function row(swatch: string, label: string, note?: string): string {
  return (
    `<li class="map-legend__row">${swatch}<span>${label}` +
    (note ? ` <span class="map-legend__note">${note}</span>` : '') +
    '</span></li>'
  );
}

export function legendContentHtml(sourceLabel: string): string {
  const source = escapeHtml(sourceLabel);
  const matchZoom = AppConstants.MAP.ZOOM_LINE_THRESHOLD;
  const groupZoom = AppConstants.MAP.ZOOM_OSM_GROUP_LINE_THRESHOLD;
  const labelZoom = AppConstants.MAP.LABEL_ICON_MIN_ZOOM;

  return (
    '<ul class="map-legend__list">' +
    row(markerSwatch('atlas-matched'), `Matched ${source} stop`) +
    row(markerSwatch('osm-matched'), 'Matched OSM stop') +
    row(markerSwatch('atlas-unmatched'), `${source} stop without OSM match`) +
    row(markerSwatch('osm-unmatched'), `OSM stop without ${source} match`) +
    row(markerSwatch('disused', 'U'), 'OSM stop marked disused') +
    '</ul><ul class="map-legend__list">' +
    row(lineSwatch('match'), 'Match', `zoom ${matchZoom}+`) +
    row(lineSwatch('group'), 'Parts of one OSM stop', `zoom ${groupZoom}+`) +
    '</ul>' +
    `<p class="map-legend__letters">From zoom ${labelZoom} letters mark: <b>D</b> ${source} duplicate, ` +
    '<b>P</b> OSM platform, <b>S</b> OSM station, <b>U</b> disused.</p>'
  );
}

/**
 * Add the legend to a map.
 */
export function addMapLegend(map: L.Map, options: MapLegendOptions = {}): L.Control {
  const leaflet = getLeaflet();
  const narrow = isMobileViewport();
  const controlFactory = leaflet.control as unknown as (opts?: L.ControlOptions) => L.Control;
  const control = controlFactory({ position: options.position || 'bottomleft' });

  control.onAdd = (): HTMLElement => {
    const bodyId = allocateBodyId();
    const container = leaflet.DomUtil.create('div', 'leaflet-control map-legend');
    container.innerHTML =
      `<button type="button" class="map-legend__toggle" aria-expanded="false" aria-controls="${bodyId}">` +
      '<i class="fas fa-list-ul" aria-hidden="true"></i> Legend</button>' +
      `<div class="map-legend__body" id="${bodyId}">${legendContentHtml(options.sourceLabel || 'ATLAS')}</div>`;
    leaflet.DomEvent.disableClickPropagation(container);
    leaflet.DomEvent.disableScrollPropagation(container);

    const toggle = container.querySelector<HTMLButtonElement>('.map-legend__toggle');
    const setOpen = (open: boolean): void => {
      container.classList.toggle('is-open', open);
      if (toggle) {
        toggle.setAttribute('aria-expanded', String(open));
      }
    };

    toggle?.addEventListener('click', () => {
      const open = !container.classList.contains('is-open');
      setOpen(open);
      writeOpen(open);
    });

    setOpen(readOpen(!narrow));
    return container;
  };

  return control.addTo(map);
}

export const MapLegend = Object.freeze({
  add: addMapLegend,
  contentHtml: legendContentHtml,
});
