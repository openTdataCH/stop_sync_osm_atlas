/**
 * Shared canonical map entity types, coordinate validation, viewport zoom
 * policy, and base tile layer factory.
 */
import type * as Leaflet from 'leaflet';
import { AppConstants } from '../shared/constants';

export type LeafletNamespace = typeof Leaflet;

export function getOptionalLeaflet(): LeafletNamespace | undefined {
  return (globalThis as unknown as { L?: LeafletNamespace }).L;
}

export function getLeaflet(): LeafletNamespace {
  const leaflet = getOptionalLeaflet();
  if (!leaflet) {
    throw new Error('Leaflet global (L) is not loaded.');
  }
  return leaflet;
}

export type EntityType = 'atlas' | 'osm' | 'gtfs';
export type EntityStatus = 'matched' | 'effectively_matched' | 'disused' | 'inactive' | 'unmatched';
export type EntityEmphasis = 'normal' | 'context' | 'focused' | 'subdued';
export type EntityLabel = 'D' | 'I' | 'P' | 'S' | 'U' | null;
export type LatLngTuple = readonly [number, number];
export type RelationshipType = 'stop_match' | 'group_link' | 'gtfs_identity';
export type ViewportZoomMode = 'overview' | 'limited' | 'full';

export interface EntityPopupRef {
  readonly id?: number | string | null;
  readonly sloid?: string | null;
  readonly osm_node_id?: string | null;
  readonly [key: string]: unknown;
}

export interface CreateEntityOptions {
  status?: string | null;
  emphasis?: string | null;
  label?: string | null;
  popupRef?: EntityPopupRef | null;
}

export interface MapEntity {
  readonly key: string;
  readonly entityType: EntityType;
  readonly identifier: string;
  readonly sourcePosition: LatLngTuple;
  readonly status: EntityStatus;
  readonly emphasis: EntityEmphasis;
  readonly label: EntityLabel;
  readonly popupRef: EntityPopupRef | null;
}

export interface MapRelationship {
  readonly key: string;
  readonly fromKey: string;
  readonly toKey: string;
  readonly relationshipType: RelationshipType;
  readonly status: 'matched';
  readonly distanceM: number | null;
}

export interface ViewportZoomPolicy {
  zoom: number;
  isOverview: boolean;
  isFullDetail: boolean;
  shouldShowBanner: boolean;
  limit: number | null;
  mode: ViewportZoomMode;
}

export interface BaseTileLayers {
  osm: L.TileLayer;
  transport: L.TileLayer;
  satellite: L.TileLayer;
}

const VALID_ENTITY_TYPES: ReadonlySet<string> = new Set<EntityType>(['atlas', 'osm', 'gtfs']);
const VALID_NON_DEFAULT_STATUSES: ReadonlySet<string> = new Set<EntityStatus>([
  'matched',
  'effectively_matched',
  'disused',
  'inactive',
]);
const VALID_NON_DEFAULT_EMPHASES: ReadonlySet<string> = new Set<EntityEmphasis>([
  'context',
  'focused',
  'subdued',
]);
const ALLOWED_LABELS_BY_TYPE: Readonly<Record<EntityType, ReadonlySet<string>>> = {
  atlas: new Set(['D', 'I']),
  osm: new Set(['P', 'S', 'U']),
  gtfs: new Set(),
};

function isEntityType(value: string): value is EntityType {
  return VALID_ENTITY_TYPES.has(value);
}

function normalizeStatus(value: string | null | undefined): EntityStatus {
  if (value && VALID_NON_DEFAULT_STATUSES.has(value)) {
    return value as EntityStatus;
  }
  return 'unmatched';
}

function normalizeEmphasis(value: string | null | undefined): EntityEmphasis {
  if (value && VALID_NON_DEFAULT_EMPHASES.has(value)) {
    return value as EntityEmphasis;
  }
  return 'normal';
}

function normalizeLabel(entityType: EntityType, value: string | null | undefined): EntityLabel {
  if (value && ALLOWED_LABELS_BY_TYPE[entityType].has(value)) {
    return value as Exclude<EntityLabel, null>;
  }
  return null;
}

export function createEntityKey(
  entityType: string,
  identifier: string | number | null | undefined,
): string | null {
  return isEntityType(entityType) && identifier != null && identifier !== ''
    ? `${entityType}:${String(identifier)}`
    : null;
}

export function finitePosition(lat: unknown, lon: unknown): LatLngTuple | null {
  if (
    lat == null ||
    lon == null ||
    String(lat).trim() === '' ||
    String(lon).trim() === ''
  ) {
    return null;
  }
  const latNum = Number(lat);
  const lonNum = Number(lon);
  if (
    !Number.isFinite(latNum) ||
    !Number.isFinite(lonNum) ||
    Math.abs(latNum) > 90 ||
    Math.abs(lonNum) > 180
  ) {
    return null;
  }
  return Object.freeze([latNum, lonNum] as const);
}

export function createEntity(
  entityType: string,
  identifier: string | number | null | undefined,
  position: readonly [unknown, unknown] | null | undefined,
  options: CreateEntityOptions = {},
): MapEntity | null {
  if (!isEntityType(entityType)) return null;
  const key = createEntityKey(entityType, identifier);
  if (!key) return null;
  const sourcePosition = position ? finitePosition(position[0], position[1]) : null;
  if (!sourcePosition) return null;
  return Object.freeze({
    key,
    entityType,
    identifier: String(identifier),
    sourcePosition,
    status: normalizeStatus(options.status),
    emphasis: normalizeEmphasis(options.emphasis),
    label: normalizeLabel(entityType, options.label),
    popupRef: options.popupRef ?? null,
  });
}

/**
 * Shared completeness thresholds for viewport-driven maps.
 *
 * Pages still own their domain-specific overview query and visibility rules;
 * this only prevents the 13/15 zoom boundaries and result budget from
 * drifting between them.
 */
export function getViewportZoomPolicy(zoom: number): ViewportZoomPolicy {
  const normalizedZoom = Number(zoom);
  const overviewZoom = AppConstants.MAP.ZOOM_MARKER_THRESHOLD;
  const fullDetailZoom = overviewZoom + AppConstants.MAP.ADDITIONAL_BANNER_ZOOM_LEVELS;
  const isOverview = normalizedZoom < overviewZoom;
  const isFullDetail = normalizedZoom >= fullDetailZoom;

  return {
    zoom: normalizedZoom,
    isOverview,
    isFullDetail,
    shouldShowBanner: !isFullDetail,
    limit: isFullDetail ? null : AppConstants.DATA_LOADING.GENERAL_LIMIT,
    mode: isOverview ? 'overview' : isFullDetail ? 'full' : 'limited',
  };
}

export function createBaseTileLayers(): BaseTileLayers {
  const leaflet = getLeaflet();
  const osm = leaflet.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: AppConstants.MAP.MAX_ZOOM,
    maxNativeZoom: AppConstants.MAP.MAX_NATIVE_ZOOM,
    attribution: '© OpenStreetMap',
  });

  const transport = leaflet.tileLayer('https://tile.memomaps.de/tilegen/{z}/{x}/{y}.png', {
    maxZoom: AppConstants.MAP.MAX_ZOOM,
    maxNativeZoom: 18,
    attribution:
      'Map <a href="https://memomaps.de/">memomaps.de</a> <a href="http://creativecommons.org/licenses/by-sa/2.0/">CC-BY-SA</a>, map data &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  });

  const satellite = leaflet.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    {
      maxZoom: AppConstants.MAP.MAX_ZOOM,
      maxNativeZoom: 19,
      attribution:
        'Tiles &copy; Esri &mdash; Source: Esri, i-cubed, USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, IGP, UPR-EBP, and the GIS User Community',
    },
  );

  return {
    osm,
    transport,
    satellite,
  };
}

export const MapShared = Object.freeze({
  finitePosition,
  createEntity,
  createEntityKey,
  getViewportZoomPolicy,
  createBaseTileLayers,
});
