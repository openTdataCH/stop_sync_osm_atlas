/**
 * Shared, domain-neutral Leaflet marker, overlap layout, and popup primitives.
 */
import { AppConstants } from '../shared/constants';
import {
  getLeaflet,
  getOptionalLeaflet,
  type EntityType,
  type LatLngTuple,
  type MapEntity,
} from './map-shared';
import {
  createDraggablePopup,
  type DraggablePopupOptions,
} from './move-popup';

const MARKER_OVERLAP_POINT_EPSILON_PX = 0.00001;
const MIN_VISIBLE_OVERLAP_OFFSET_PX = 0.5;

const ENTITY_TYPE_RANK: Readonly<Record<string, number>> = {
  atlas: 0,
  osm: 1,
  gtfs: 2,
};

// Cache L.divIcon instances per L.divIcon function so test mocks never read stale icons.
const divIconCacheByFactory = new WeakMap<object, Map<string, L.DivIcon>>();

function getDivIconCache(): Map<string, L.DivIcon> {
  const divIconFactory = getLeaflet().divIcon;
  let cache = divIconCacheByFactory.get(divIconFactory);
  if (!cache) {
    cache = new Map<string, L.DivIcon>();
    divIconCacheByFactory.set(divIconFactory, cache);
  }
  return cache;
}

function getCachedDivIcon(
  key: string,
  html: string,
  className: string,
  size: [number, number],
  anchor: [number, number],
): L.DivIcon {
  const cache = getDivIconCache();
  const existing = cache.get(key);
  if (existing) {
    return existing;
  }
  const icon = getLeaflet().divIcon({
    html,
    className,
    iconSize: size,
    iconAnchor: anchor,
  });
  cache.set(key, icon);
  return icon;
}

export interface EntityMarkerStyle {
  color: string;
  fillColor: string;
  textColor?: string;
  radius: number;
  weight: number;
  opacity: number;
  fillOpacity: number;
}

// A circle with a letter, the size of the circle marker it replaces: the
// stroke is centred on the circle's edge, so the box leaves room for its
// outer half, which would otherwise be clipped flat on four sides.
function getCachedLabeledCircleIcon(
  keyPrefix: string,
  style: EntityMarkerStyle,
  letter: string,
): L.DivIcon {
  const { color, fillColor, fillOpacity, weight, radius } = style;
  const textColor = style.textColor || 'white';
  const size = radius * 2 + weight;
  const center = size / 2;
  const key = `${keyPrefix}|${color}|${fillColor}|${textColor}|${letter}|${radius}|${weight}|${fillOpacity}`;
  const html =
    `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<circle cx="${center}" cy="${center}" r="${radius}" fill="${fillColor}" fill-opacity="${fillOpacity}" stroke="${color}" stroke-width="${weight}"/>` +
    `<text x="${center}" y="${center}" dy="0.35em" text-anchor="middle" fill="${textColor}" font-size="${radius + 2}" font-weight="bold">${letter}</text>` +
    '</svg>';
  return getCachedDivIcon(key, html, 'custom-div-icon', [size, size], [center, center]);
}

export interface ClusterProjectionMap {
  getMaxZoom?(): number;
  getZoom?(): number;
  project?(latlng: [number, number], zoom?: number): { x: number; y: number };
  unproject?(point: L.Point, zoom?: number): { lat: number; lng: number };
}

export interface ClusterMarkerMetadata {
  key?: string;
  entityType?: EntityType | string;
}

export interface MarkerClusterManagerOptions {
  map?: ClusterProjectionMap | null;
  zoom?: number | null;
  overlapDistance?: number;
  referenceZoom?: number;
}

export type StoredClusterEntry<TData extends ClusterMarkerMetadata> = TData & {
  lat: number;
  lon: number;
};

export interface ClusteredMarkerEntry<TData extends ClusterMarkerMetadata> {
  lat: number;
  lon: number;
  markerData: StoredClusterEntry<TData>;
}

interface ProjectedPoint {
  x: number;
  y: number;
}

interface LocatedClusterMember<TData extends ClusterMarkerMetadata> {
  entry: StoredClusterEntry<TData>;
  point: ProjectedPoint;
}

interface ClusterGroup<TData extends ClusterMarkerMetadata> {
  anchor: ProjectedPoint;
  members: LocatedClusterMember<TData>[];
}

/**
 * Groups near-coincident markers within a maximum-zoom pixel threshold and
 * gives each member a small, stable display displacement. Source coordinates
 * are never mutated; callers receive separate display coordinates.
 */
export class MarkerClusterManager<TData extends ClusterMarkerMetadata = ClusterMarkerMetadata> {
  readonly map: ClusterProjectionMap | null;
  readonly zoom: number | null;
  readonly entries: StoredClusterEntry<TData>[] = [];
  readonly offsetRadius: number;
  readonly coordinateTolerance: number;
  readonly overlapDistance: number;
  readonly referenceZoom: number;

  constructor(options: MarkerClusterManagerOptions = {}) {
    this.map = options.map ?? null;
    this.zoom = typeof options.zoom === 'number' ? options.zoom : null;
    this.offsetRadius = AppConstants.MARKERS.CLUSTER_OFFSET_RADIUS;
    this.coordinateTolerance = AppConstants.MARKERS.COORDINATE_TOLERANCE;
    this.overlapDistance =
      typeof options.overlapDistance === 'number' && options.overlapDistance > 0
        ? options.overlapDistance
        : this.offsetRadius * 2;
    this.referenceZoom = this._resolveReferenceZoom(options.referenceZoom);
  }

  private _resolveReferenceZoom(override?: number): number {
    if (typeof override === 'number' && Number.isFinite(override)) return override;
    if (this.map && typeof this.map.getMaxZoom === 'function') {
      const mapMaxZoom = this.map.getMaxZoom();
      if (typeof mapMaxZoom === 'number' && Number.isFinite(mapMaxZoom)) return mapMaxZoom;
    }
    const configuredMaxZoom = AppConstants.MAP.MAX_ZOOM;
    return typeof configuredMaxZoom === 'number' && Number.isFinite(configuredMaxZoom)
      ? configuredMaxZoom
      : 20;
  }

  private _hasProjection(): boolean {
    return Boolean(
      this.map &&
        typeof this.map.project === 'function' &&
        typeof this.map.unproject === 'function',
    );
  }

  private _hasVisibleLayoutOffset(): boolean {
    if (typeof this.zoom !== 'number' || !Number.isFinite(this.zoom)) return true;
    const currentPixelRadius = this.offsetRadius * Math.pow(2, this.zoom - this.referenceZoom);
    return currentPixelRadius >= MIN_VISIBLE_OVERLAP_OFFSET_PX;
  }

  private _sortEntries(entries: StoredClusterEntry<TData>[]): StoredClusterEntry<TData>[] {
    return entries.sort((a, b) => {
      const aRank = a.entityType ? (ENTITY_TYPE_RANK[a.entityType] ?? 9) : 9;
      const bRank = b.entityType ? (ENTITY_TYPE_RANK[b.entityType] ?? 9) : 9;
      const typeDifference = aRank - bRank;
      if (typeDifference !== 0) return typeDifference;
      const aKey = String(a.key ?? '');
      const bKey = String(b.key ?? '');
      return aKey.localeCompare(bKey);
    });
  }

  /**
   * Adds a marker without changing its source coordinate.
   */
  addMarker(lat: unknown, lon: unknown, markerData: TData): boolean {
    const sourceLat =
      lat == null || (typeof lat === 'string' && lat.trim() === '') ? NaN : Number(lat);
    const sourceLon =
      lon == null || (typeof lon === 'string' && lon.trim() === '') ? NaN : Number(lon);
    if (!Number.isFinite(sourceLat) || !Number.isFinite(sourceLon)) return false;

    this.entries.push({
      ...markerData,
      lat: sourceLat,
      lon: sourceLon,
    });
    return true;
  }

  private _locateEntries(): {
    useProjection: boolean;
    threshold: number;
    members: LocatedClusterMember<TData>[];
  } {
    const useProjection = this._hasProjection();
    const entries = this._sortEntries(this.entries.slice());
    return {
      useProjection,
      threshold: useProjection ? this.overlapDistance : this.coordinateTolerance,
      members: entries.map((entry) => {
        const point =
          useProjection && this.map?.project
            ? this.map.project([entry.lat, entry.lon], this.referenceZoom)
            : { x: entry.lon, y: entry.lat };
        return { entry, point: { x: Number(point.x), y: Number(point.y) } };
      }),
    };
  }

  /**
   * Build non-transitive proximity groups around deterministic anchors.
   * A spatial index avoids coordinate-rounding boundaries and keeps dense
   * co-located data linear rather than comparing every marker with every other.
   */
  private _buildGroups(): { groups: ClusterGroup<TData>[]; useProjection: boolean } {
    const located = this._locateEntries();
    const threshold = located.threshold;
    const thresholdSquared = threshold * threshold;
    const grid = new Map<string, ClusterGroup<TData>[]>();
    const groups: ClusterGroup<TData>[] = [];

    const cellKey = (x: number, y: number): string => `${x}:${y}`;

    for (const member of located.members) {
      const cellX = Math.floor(member.point.x / threshold);
      const cellY = Math.floor(member.point.y / threshold);
      let selectedGroup: ClusterGroup<TData> | null = null;
      let selectedDistanceSquared = Infinity;

      for (let x = cellX - 1; x <= cellX + 1; x += 1) {
        for (let y = cellY - 1; y <= cellY + 1; y += 1) {
          const candidates = grid.get(cellKey(x, y));
          if (!candidates) continue;
          for (const group of candidates) {
            const dx = member.point.x - group.anchor.x;
            const dy = member.point.y - group.anchor.y;
            const distanceSquared = dx * dx + dy * dy;
            if (distanceSquared <= thresholdSquared && distanceSquared < selectedDistanceSquared) {
              selectedGroup = group;
              selectedDistanceSquared = distanceSquared;
            }
          }
        }
      }

      if (selectedGroup) {
        selectedGroup.members.push(member);
        continue;
      }

      const group: ClusterGroup<TData> = { anchor: member.point, members: [member] };
      groups.push(group);
      const key = cellKey(cellX, cellY);
      let bucket = grid.get(key);
      if (!bucket) {
        bucket = [];
        grid.set(key, bucket);
      }
      bucket.push(group);
    }

    return { groups, useProjection: located.useProjection };
  }

  private _unprojectDisplayPoint(
    point: ProjectedPoint,
    useProjection: boolean,
  ): { lat: number; lon: number } {
    if (useProjection && this.map?.unproject) {
      const leaflet = getOptionalLeaflet();
      const leafletPoint =
        leaflet && typeof leaflet.point === 'function'
          ? leaflet.point(point.x, point.y)
          : (point as L.Point);
      const latLng = this.map.unproject(leafletPoint, this.referenceZoom);
      return { lat: Number(latLng.lat), lon: Number(latLng.lng) };
    }
    return { lat: point.y, lon: point.x };
  }

  private _layoutGroup(
    group: ClusterGroup<TData>,
    useProjection: boolean,
  ): ClusteredMarkerEntry<TData>[] {
    const firstMember = group.members[0];
    if (!firstMember) return [];
    if (group.members.length === 1) {
      const entry = firstMember.entry;
      return [{ lat: entry.lat, lon: entry.lon, markerData: entry }];
    }

    const origin = firstMember.point;
    const centerOffset = group.members.reduce(
      (total, member) => ({
        x: total.x + (member.point.x - origin.x),
        y: total.y + (member.point.y - origin.y),
      }),
      { x: 0, y: 0 },
    );
    const center = {
      x: origin.x + centerOffset.x / group.members.length,
      y: origin.y + centerOffset.y / group.members.length,
    };
    const fallbackRadius = (this.offsetRadius * 360) / (256 * Math.pow(2, this.referenceZoom));
    const radius = useProjection ? this.offsetRadius : fallbackRadius;

    return group.members.map((member, index) => {
      let dx = member.point.x - center.x;
      let dy = member.point.y - center.y;
      const distance = Math.sqrt(dx * dx + dy * dy);

      if (distance > MARKER_OVERLAP_POINT_EPSILON_PX) {
        dx /= distance;
        dy /= distance;
      } else {
        const angle = (2 * Math.PI * index) / group.members.length;
        dx = Math.cos(angle);
        dy = Math.sin(angle);
      }

      const display = this._unprojectDisplayPoint(
        {
          x: member.point.x + radius * dx,
          y: member.point.y + radius * dy,
        },
        useProjection,
      );
      return { lat: display.lat, lon: display.lon, markerData: member.entry };
    });
  }

  /**
   * Returns stable display coordinates without creating Leaflet markers.
   */
  getClusteredData(): ClusteredMarkerEntry<TData>[] {
    // At lower zooms the stable reference-zoom offset is subpixel. Avoid
    // projecting and grouping thousands of markers for no visible result.
    if (!this._hasVisibleLayoutOffset()) {
      return this.entries.map((entry) => ({
        lat: entry.lat,
        lon: entry.lon,
        markerData: entry,
      }));
    }
    const layout = this._buildGroups();
    return layout.groups.flatMap((group) => this._layoutGroup(group, layout.useProjection));
  }
}

// These styles depend only on the canonical contract, never on backend payload fields.
export function getEntityStyle(entity: MapEntity): EntityMarkerStyle {
  const colors = AppConstants.COLORS;
  const palette: Readonly<Record<EntityType, readonly [string, string]>> = {
    atlas: [colors.ATLAS_MATCHED, colors.ATLAS_UNMATCHED],
    osm: [colors.OSM_MATCHED, colors.OSM_UNMATCHED],
    gtfs: [colors.GTFS_MATCHED, colors.GTFS_UNMATCHED],
  };
  const isGtfs = entity.entityType === 'gtfs';
  if (entity.status === 'disused' || entity.status === 'inactive') {
    // A hollow ring: out of service in OSM or inactive in ATLAS.
    const color = entity.status === 'inactive' ? colors.ATLAS_INACTIVE : colors.OSM_DISUSED;
    return {
      color,
      fillColor: '#FFFFFF',
      textColor: color,
      radius: AppConstants.MARKERS.DEFAULT_RADIUS,
      weight: AppConstants.MARKERS.DEFAULT_WEIGHT,
      opacity: entity.emphasis === 'subdued' ? 0.4 : entity.emphasis === 'context' ? 0.6 : 1,
      fillOpacity: entity.emphasis === 'subdued' ? 0.2 : 0.9,
    };
  }
  const pair = palette[entity.entityType];
  const color = entity.status === 'unmatched' ? pair[1] : pair[0];
  return {
    color,
    fillColor: color,
    radius: isGtfs ? 5 : AppConstants.MARKERS.DEFAULT_RADIUS,
    weight: isGtfs ? 1.5 : AppConstants.MARKERS.DEFAULT_WEIGHT,
    opacity: entity.emphasis === 'subdued' ? 0.4 : entity.emphasis === 'context' ? 0.6 : 1,
    fillOpacity:
      entity.emphasis === 'subdued'
        ? 0.2
        : entity.emphasis === 'context'
          ? 0.6
          : isGtfs
            ? 0.85
            : AppConstants.MARKERS.DEFAULT_FILL_OPACITY,
  };
}

export function getEntityRenderSignature(entity: MapEntity, zoom?: number): string {
  const style = getEntityStyle(entity);
  const labelMinZoom = AppConstants.MAP.LABEL_ICON_MIN_ZOOM;
  const label = typeof zoom === 'number' && zoom >= labelMinZoom ? entity.label : null;
  return [entity.entityType, style.color, style.fillColor, label || 'circle', entity.emphasis].join(
    '|',
  );
}

export interface EntityRenderDescriptor {
  key: string;
  entity: MapEntity;
  position: LatLngTuple;
  displayPosition: LatLngTuple;
  zoom: number | undefined;
  renderSignature: string;
}

export interface EntityLayoutOptions {
  map?: ClusterProjectionMap | null;
  zoom?: number;
  overlap?: boolean;
  sourcePositionsByKey?: ReadonlyMap<string, LatLngTuple> | null;
}

export interface EntityLayoutResult {
  descriptors: EntityRenderDescriptor[];
  displayPositionsByKey: Map<string, LatLngTuple>;
}

interface LayoutClusterEntry extends ClusterMarkerMetadata {
  key: string;
  entityType: EntityType;
  entity: MapEntity;
}

export function layoutEntities(
  entities: readonly MapEntity[],
  options: EntityLayoutOptions = {},
): EntityLayoutResult {
  const zoom = options.zoom ?? options.map?.getZoom?.();
  const manager = new MarkerClusterManager<LayoutClusterEntry>({
    map: options.map,
    zoom,
  });
  for (const entity of entities) {
    manager.addMarker(entity.sourcePosition[0], entity.sourcePosition[1], {
      key: entity.key,
      entityType: entity.entityType,
      entity,
    });
  }
  const entries =
    options.overlap === false
      ? manager.entries.map((entry) => ({ lat: entry.lat, lon: entry.lon, markerData: entry }))
      : manager.getClusteredData();
  const displayPositionsByKey = new Map<string, LatLngTuple>(options.sourcePositionsByKey ?? []);
  const descriptors: EntityRenderDescriptor[] = entries.map((entry) => {
    const entity = entry.markerData.entity;
    const displayPosition: LatLngTuple = Object.freeze([entry.lat, entry.lon] as const);
    displayPositionsByKey.set(entity.key, displayPosition);
    // The registry uses position for validation and default marker updates.
    return {
      key: entity.key,
      entity,
      position: displayPosition,
      displayPosition,
      zoom,
      renderSignature: getEntityRenderSignature(entity, zoom),
    };
  });
  return { descriptors, displayPositionsByKey };
}

interface LeafletCircleMarkerWithPopupInternals extends L.CircleMarker {
  _openPopup?: (event: L.LeafletEvent) => void;
  _popup?: (L.Popup & { _source?: L.Layer }) | null;
}

// Clicking the marker of an open popup closes it, as Leaflet already does for
// icon markers. For a circle marker (a Path) Leaflet opens the popup again at
// the click instead, which rebuilds its content and drops the view the user had
// open. Set on the instance before any bindPopup(), which registers
// this._openPopup as the marker's click handler.
function closePopupOnSecondClick(marker: L.CircleMarker): L.CircleMarker {
  const internal = marker as LeafletCircleMarkerWithPopupInternals;
  const openPopup = internal?._openPopup;
  if (typeof openPopup !== 'function') return marker;
  internal._openPopup = function (this: LeafletCircleMarkerWithPopupInternals, event: L.LeafletEvent) {
    if (this._popup && this._popup._source === this && this.isPopupOpen()) {
      getLeaflet().DomEvent.stop(event as unknown as Event);
      this.closePopup();
      return;
    }
    openPopup.call(this, event);
  };
  return marker;
}

export interface CreateEntityMarkerInput {
  entity: MapEntity;
  displayPosition: LatLngTuple;
  zoom?: number;
}

export function createEntityMarker(
  descriptor: CreateEntityMarkerInput,
): L.Marker | L.CircleMarker {
  const leaflet = getLeaflet();
  const { entity, displayPosition, zoom } = descriptor;
  const style = getEntityStyle(entity);
  const labelMinZoom = AppConstants.MAP.LABEL_ICON_MIN_ZOOM;
  const latLng: [number, number] = [displayPosition[0], displayPosition[1]];
  if (entity.label && typeof zoom === 'number' && zoom >= labelMinZoom) {
    const icon = getCachedLabeledCircleIcon(entity.entityType, style, entity.label);
    return leaflet.marker(latLng, { icon, opacity: style.opacity });
  }
  return closePopupOnSecondClick(leaflet.circleMarker(latLng, style));
}

export interface RenderLayerTarget {
  addLayer(layer: L.Layer): unknown;
}

export interface BatchInsertResult {
  status: 'complete' | 'cancelled';
  added: number;
}

export interface BatchedRenderResult {
  markers: (L.Marker | L.CircleMarker)[];
  batchComplete: Promise<BatchInsertResult>;
  cancelBatch: () => void;
}

export interface RenderEntitiesOptions extends EntityLayoutOptions {
  layout?: EntityLayoutResult;
  bindPopup?: (marker: L.Marker | L.CircleMarker, entity: MapEntity) => void;
}

export interface RenderEntitiesBatchedOptions extends RenderEntitiesOptions {
  batchSize?: number;
}

function addLayersInChunks(
  layer: RenderLayerTarget,
  markers: readonly (L.Marker | L.CircleMarker)[],
  batchSize = 200,
): { complete: Promise<BatchInsertResult>; cancel: () => void } {
  let currentIndex = 0;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let cancelled = false;
  let settle: ((result: BatchInsertResult) => void) | null = null;
  const complete = new Promise<BatchInsertResult>((resolve) => {
    settle = resolve;
  });

  function finish(status: 'complete' | 'cancelled'): void {
    if (!settle) return;
    const resolve = settle;
    settle = null;
    resolve({ status, added: currentIndex });
  }

  function addNextChunk(): void {
    timeoutId = null;
    if (cancelled) {
      finish('cancelled');
      return;
    }
    const end = Math.min(currentIndex + batchSize, markers.length);
    for (let i = currentIndex; i < end; i += 1) {
      const marker = markers[i];
      if (!marker) continue;
      try {
        layer.addLayer(marker);
      } catch {
        // Skip layer errors for torn-down maps.
      }
    }
    currentIndex = end;
    if (currentIndex < markers.length) {
      timeoutId = setTimeout(addNextChunk, 0);
    } else {
      finish('complete');
    }
  }

  addNextChunk();

  return {
    complete,
    cancel(): void {
      if (cancelled || !settle) return;
      cancelled = true;
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      timeoutId = null;
      finish('cancelled');
    },
  };
}

export function renderEntities(
  entities: readonly MapEntity[],
  layer: RenderLayerTarget,
  options: RenderEntitiesOptions = {},
): (L.Marker | L.CircleMarker)[] {
  const layout = options.layout ?? layoutEntities(entities, options);
  return layout.descriptors.map((descriptor) => {
    const marker = createEntityMarker(descriptor);
    if (options.bindPopup) {
      options.bindPopup(marker, descriptor.entity);
    }
    layer.addLayer(marker);
    return marker;
  });
}

export function renderEntitiesBatched(
  entities: readonly MapEntity[],
  layer: RenderLayerTarget,
  options: RenderEntitiesBatchedOptions = {},
): BatchedRenderResult {
  const layout = options.layout ?? layoutEntities(entities, options);
  const markers = layout.descriptors.map((descriptor) => {
    const marker = createEntityMarker(descriptor);
    if (options.bindPopup) {
      options.bindPopup(marker, descriptor.entity);
    }
    return marker;
  });
  const batch = addLayersInChunks(layer, markers, options.batchSize ?? 200);
  return {
    markers,
    batchComplete: batch.complete,
    cancelBatch: batch.cancel,
  };
}

/**
 * Creates a draggable Leaflet popup (or standard L.popup fallback) with
 * consistent application defaults.
 */
export function createPopupWithOptions(
  content: L.Content,
  overrides?: DraggablePopupOptions,
): L.Popup {
  const options: DraggablePopupOptions = {
    autoClose: false,
    closeOnClick: false,
    autoPan: false,
    maxWidth: AppConstants.POPUP.RESIZE_MAX_WIDTH_PX,
    closeButton: true,
    className: 'customPopup permanent-popup',
    ...overrides,
  };

  const leaflet = getLeaflet();
  const canUseDraggable =
    leaflet.Popup != null &&
    typeof (leaflet.Popup as unknown as { extend?: unknown }).extend === 'function';

  const popup = canUseDraggable ? createDraggablePopup(options) : leaflet.popup(options);
  return popup.setContent(content);
}

export const MapRenderer = Object.freeze({
  MarkerClusterManager,
  getEntityStyle,
  getEntityRenderSignature,
  layoutEntities,
  createEntityMarker,
  renderEntities,
  renderEntitiesBatched,
  createPopupWithOptions,
});
