/**
 * Small Leaflet map factory with explicit configuration and cleanup.
 */
import { createBaseTileLayers, getLeaflet, type BaseTileLayers } from './map-shared';
import { PopupLines } from './move-popup';

// Paths (circle markers and lines) are drawn on one canvas per map: as SVG
// elements, a few thousand of them made panning stutter on slower devices.
// The canvas reaches this share of the view past each edge, so a drag
// shows what is there before the redraw at its end (the viewport maps load
// stops 0.35 past each edge). Its memory grows with (1 + 2 × padding)²:
// above about 0.35, a full-screen iPad passes Safari's 16.7-megapixel
// canvas limit and draws nothing.
const CANVAS_PADDING = 0.3;

// A finger is less precise than a mouse: on touch screens a tap this many
// pixels outside a path still hits it, which makes a 14 px marker a 24 px
// target.
const TOUCH_TOLERANCE_PX = 5;

export interface MapCoreViewOptions {
  center?: L.LatLngExpression;
  zoom?: number;
}

export type MapCoreMapOptions = Omit<L.MapOptions, 'maxBounds'> & {
  maxBounds?: L.LatLngBoundsExpression | null;
};

export interface LayerGroupConfig {
  layer?: L.LayerGroup;
  factory?: (context: { map: L.Map; name: string }) => L.LayerGroup;
  initialLayers?: L.Layer[];
  options?: L.LayerOptions;
  visible?: boolean;
  controlLabel?: string;
  label?: string;
  showInControl?: boolean;
}

export type LayerGroupSpec = true | L.LayerGroup | LayerGroupConfig;

export type BaseLayersOption =
  | false
  | BaseTileLayers
  | Record<string, L.Layer>
  | ((map: L.Map) => BaseTileLayers | Record<string, L.Layer>);

export interface MapCoreControlsOptions {
  zoom?: boolean | L.Control.ZoomOptions;
  layers?: boolean | L.Control.LayersOptions;
}

export interface MapCoreControls {
  zoom?: L.Control.Zoom;
  layers?: L.Control.Layers;
}

export interface MapCoreOptions<
  TLayerGroups extends Record<string, LayerGroupSpec> = Record<string, LayerGroupSpec>,
> {
  container: string | HTMLElement;
  view?: MapCoreViewOptions;
  mapOptions?: MapCoreMapOptions;
  baseLayers?: BaseLayersOption;
  defaultBaseLayer?: string | L.Layer;
  layerGroups?: TLayerGroups;
  controls?: MapCoreControlsOptions;
  popupBehavior?: boolean;
  invalidateOnResize?: boolean;
}

export interface MapCoreInstance<TLayerNames extends string = string> {
  map: L.Map;
  layers: Record<TLayerNames, L.LayerGroup>;
  baseLayers: Record<string, L.Layer>;
  controls: MapCoreControls;
  invalidateSize(options?: boolean | L.ZoomPanOptions): L.Map | undefined;
  destroy(): void;
}

interface ManagedPopup {
  removeConnectionLine?: () => void;
  _updatePosition?: () => void;
  _line?: unknown;
  _removeLine?: () => void;
}

function normalizeControlOptions<T extends object>(value: boolean | T | undefined): T | null {
  if (!value) return null;
  return value === true ? ({} as T) : { ...value };
}

function addLayerToMap(map: L.Map, layer: L.Layer | null | undefined): void {
  if (!layer) return;
  if (typeof layer.addTo === 'function') {
    layer.addTo(map);
  } else if (typeof map.addLayer === 'function') {
    map.addLayer(layer);
  } else {
    throw new Error('MapCore received a layer that cannot be added to the map.');
  }
}

function isBaseTileLayers(layers: BaseTileLayers | Record<string, L.Layer>): layers is BaseTileLayers {
  const candidate = layers as Record<string, unknown>;
  return Boolean(
    candidate.osm &&
      candidate.transport &&
      candidate.satellite &&
      !candidate.OpenStreetMap &&
      !candidate['Transport Map'] &&
      !candidate.Satellite,
  );
}

function defaultBaseLayers(): Record<string, L.Layer> {
  const shared = createBaseTileLayers();
  return {
    OpenStreetMap: shared.osm,
    'Transport Map': shared.transport,
    Satellite: shared.satellite,
  };
}

function resolveBaseLayers(
  option: BaseLayersOption | undefined,
  map: L.Map,
): Record<string, L.Layer> {
  if (option === false) return {};
  const layers = typeof option === 'function' ? option(map) : option;
  if (layers == null) return defaultBaseLayers();
  if (isBaseTileLayers(layers)) {
    return {
      OpenStreetMap: layers.osm,
      'Transport Map': layers.transport,
      Satellite: layers.satellite,
    };
  }
  return { ...layers };
}

function isLayerGroup(value: unknown): value is L.LayerGroup {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { addTo?: unknown }).addTo === 'function' &&
    typeof (value as { addLayer?: unknown }).addLayer === 'function'
  );
}

function isTouchScreen(): boolean {
  return (
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
  );
}

function teardownPopupLine(popup: ManagedPopup): void {
  if (typeof popup.removeConnectionLine === 'function') {
    try {
      popup.removeConnectionLine();
    } catch {
      // Popup teardown should not prevent the map from closing it.
    }
    return;
  }
  if (popup._line && typeof popup._removeLine === 'function') {
    try {
      popup._removeLine();
    } catch {
      // Popup teardown should not prevent the map from closing it.
    }
  }
}

function createPopupBehavior(map: L.Map, enabled: boolean | undefined): () => void {
  if (!enabled) return () => {};
  const openPopups = new Set<ManagedPopup>();

  const update = (): void => {
    PopupLines.updateAll(map);
    openPopups.forEach((popup) => {
      if (typeof popup._updatePosition === 'function') {
        popup._updatePosition();
      }
    });
  };

  const onOpen = (event: L.PopupEvent): void => {
    const popup = event?.popup as unknown as ManagedPopup | undefined;
    if (popup) openPopups.add(popup);
  };

  const onClose = (event: L.PopupEvent): void => {
    const popup = event?.popup as unknown as ManagedPopup | undefined;
    if (!popup) return;
    openPopups.delete(popup);
    teardownPopupLine(popup);
  };

  map.on('popupopen', onOpen);
  map.on('popupclose', onClose);
  map.on('move', update);
  map.on('zoom', update);

  return () => {
    map.off('popupopen', onOpen);
    map.off('popupclose', onClose);
    map.off('move', update);
    map.off('zoom', update);
    openPopups.forEach(teardownPopupLine);
    openPopups.clear();
  };
}

export function createMapCore<
  TLayerGroups extends Record<string, LayerGroupSpec> = Record<string, LayerGroupSpec>,
>(options: MapCoreOptions<TLayerGroups>): MapCoreInstance<Extract<keyof TLayerGroups, string>> {
  const leaflet = getLeaflet();
  const { container } = options;
  if (!container) {
    throw new Error('MapCore requires options.container.');
  }

  const view = options.view ?? {};
  const { maxBounds, ...restMapOptions } = options.mapOptions ?? {};
  const mapOptions: L.MapOptions = { ...restMapOptions };
  if (maxBounds != null) {
    mapOptions.maxBounds = maxBounds;
  }

  const configuredControls = options.controls ?? {};

  // An explicitly configured zoom control replaces Leaflet's built-in
  // control; otherwise Leaflet would render two controls.
  if (configuredControls.zoom) {
    mapOptions.zoomControl = false;
  }

  if (!mapOptions.renderer) {
    mapOptions.renderer = leaflet.canvas({
      padding: CANVAS_PADDING,
      tolerance: isTouchScreen() ? TOUCH_TOLERANCE_PX : 0,
    });
  }

  const map = leaflet.map(container, mapOptions);
  if (view.center != null && view.zoom != null) {
    map.setView(view.center, view.zoom);
  }

  const cleanup: Array<() => void> = [];
  const controls: MapCoreControls = {};
  let destroyed = false;

  const baseLayers = resolveBaseLayers(options.baseLayers, map);
  const baseLayerNames = Object.keys(baseLayers);
  let defaultBase: L.Layer | undefined;
  if (typeof options.defaultBaseLayer === 'string') {
    if (!Object.prototype.hasOwnProperty.call(baseLayers, options.defaultBaseLayer)) {
      throw new Error(`MapCore defaultBaseLayer "${options.defaultBaseLayer}" does not exist.`);
    }
    defaultBase = baseLayers[options.defaultBaseLayer];
  } else {
    defaultBase = options.defaultBaseLayer;
  }
  if (!defaultBase && baseLayerNames.length > 0) {
    const firstName = baseLayerNames[0];
    if (firstName !== undefined) {
      defaultBase = baseLayers[firstName];
    }
  }
  if (defaultBase) {
    addLayerToMap(map, defaultBase);
  }

  const layers: Record<string, L.LayerGroup> = {};
  const overlayControlLayers: Record<string, L.Layer> = {};
  const layerConfigs: Record<string, LayerGroupSpec> = options.layerGroups ?? {};

  for (const name of Object.keys(layerConfigs)) {
    const supplied = layerConfigs[name];
    let config: LayerGroupConfig = supplied === true || supplied == null ? {} : (supplied as LayerGroupConfig);
    let layer: L.LayerGroup;

    if (isLayerGroup(supplied)) {
      layer = supplied;
      config = {};
    } else if (config.layer) {
      layer = config.layer;
    } else if (typeof config.factory === 'function') {
      layer = config.factory({ map, name });
    } else {
      layer = leaflet.layerGroup(config.initialLayers ?? [], config.options);
    }

    if (!layer) {
      throw new Error(`MapCore could not create layer group "${name}".`);
    }
    layers[name] = layer;
    if (config.visible !== false) {
      addLayerToMap(map, layer);
    }

    const label = config.controlLabel || config.label;
    if (label || config.showInControl) {
      overlayControlLayers[label || name] = layer;
    }
  }

  const zoomControlOptions = normalizeControlOptions<L.Control.ZoomOptions>(
    configuredControls.zoom,
  );
  if (zoomControlOptions) {
    if (!leaflet.control || typeof leaflet.control.zoom !== 'function') {
      throw new Error('MapCore zoom control requires Leaflet L.control.zoom().');
    }
    controls.zoom = leaflet.control.zoom(zoomControlOptions).addTo(map);
  }

  const layerControlOptions = normalizeControlOptions<L.Control.LayersOptions>(
    configuredControls.layers,
  );
  if (layerControlOptions) {
    if (!leaflet.control || typeof leaflet.control.layers !== 'function') {
      throw new Error('MapCore layer control requires Leaflet L.control.layers().');
    }
    controls.layers = leaflet.control
      .layers(baseLayers, overlayControlLayers, layerControlOptions)
      .addTo(map);
  }

  cleanup.push(createPopupBehavior(map, options.popupBehavior));

  function invalidateSize(invalidateOptions?: boolean | L.ZoomPanOptions): L.Map | undefined {
    if (!destroyed && typeof map.invalidateSize === 'function') {
      return map.invalidateSize(invalidateOptions);
    }
    return undefined;
  }

  if (options.invalidateOnResize) {
    const onResize = (): void => {
      invalidateSize();
    };
    window.addEventListener('resize', onResize);
    cleanup.push(() => {
      window.removeEventListener('resize', onResize);
    });
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    cleanup.reverse().forEach((remove) => remove());
    if (controls.zoom && typeof controls.zoom.remove === 'function') {
      controls.zoom.remove();
    }
    if (controls.layers && typeof controls.layers.remove === 'function') {
      controls.layers.remove();
    }
    if (typeof map.remove === 'function') {
      map.remove();
    }
  }

  return {
    map,
    layers: layers as Record<Extract<keyof TLayerGroups, string>, L.LayerGroup>,
    baseLayers,
    controls,
    invalidateSize,
    destroy,
  };
}

export const MapCore = Object.freeze({
  create: createMapCore,
});
