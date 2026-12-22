/**
 * Application-wide constants and configuration values.
 */

// The map shows Switzerland: it opens on the whole country and cannot be panned far from it.
export const MAP = Object.freeze({
  MIN_ZOOM: 8,
  ZOOM_MARKER_THRESHOLD: 13,
  ZOOM_LINE_THRESHOLD: 13,
  ZOOM_OSM_GROUP_LINE_THRESHOLD: 17,
  LABEL_ICON_MIN_ZOOM: 18,
  ADDITIONAL_BANNER_ZOOM_LEVELS: 2,
  DEFAULT_CENTER: [46.8, 8.2] as [number, number],
  DEFAULT_ZOOM: 8,
  MAX_ZOOM: 20,
  MAX_NATIVE_ZOOM: 19,
  MAX_BOUNDS: [
    [45.5, 5.5],
    [48, 11],
  ] as [[number, number], [number, number]],
  MAX_BOUNDS_VISCOSITY: 1.0,
});

export const DATA_LOADING = Object.freeze({
  GENERAL_LIMIT: 1800,
  VIEW_DEBOUNCE_MS: 150,
});

export const POPUP = Object.freeze({
  MIN_WIDTH: 130,
  RESIZE_MARGIN: 10,
  WIDTH_PX: 260,
  RESIZE_MAX_WIDTH_PX: 420,
});

export const MARKERS = Object.freeze({
  CLUSTER_OFFSET_RADIUS: 5,
  COORDINATE_TOLERANCE: 0.00001,
  DEFAULT_RADIUS: 6,
  DEFAULT_WEIGHT: 2,
  DEFAULT_FILL_OPACITY: 0.5,
});

export const COLORS = Object.freeze({
  ATLAS_MATCHED: '#174092',
  OSM_MATCHED: '#4CAF50',
  GTFS_MATCHED: '#F0AD4E',
  ATLAS_UNMATCHED: '#DC3545',
  ATLAS_INACTIVE: '#DC3545',
  OSM_UNMATCHED: '#6C757D',
  OSM_DISUSED: '#6C757D',
  GTFS_UNMATCHED: '#6C757D',
  LINE_ATLAS_OSM: '#174092',
  LINE_OSM_GROUP: '#4CAF50',
  LINE_OSM_GROUP_DASH: '6,4',
  NOT_SHARED: '#D97706',
});

export const AppConstants = {
  MAP,
  DATA_LOADING,
  POPUP,
  MARKERS,
  COLORS,
} as const;
