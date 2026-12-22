/**
 * API-specific normalization into canonical map entities and relationships.
 * Renderers receive only canonical entities and relationships produced here.
 */
import type {
  GtfsSloidMapAtlasStop,
  GtfsSloidMapGtfsStop,
  GtfsSloidMapMatch,
  OsmGroupPartner,
  OsmMatchRow,
  OsmTwoSidedLink,
  StopData,
  ViewportStopRow,
} from '../../types/api';
import {
  createEntity,
  finitePosition,
  type EntityEmphasis,
  type EntityLabel,
  type EntityPopupRef,
  type EntityType,
  type LatLngTuple,
  type MapEntity,
  type MapRelationship,
  type RelationshipType,
} from './map-shared';

export interface EntitySnapshot {
  entities: MapEntity[];
  relationships: MapRelationship[];
  sourcePositionsByKey: Map<string, LatLngTuple>;
}

export interface OsmMatchLike {
  osm_id?: number | string | null;
  osm_node_id?: string | null;
  osm_lat?: number | string | null;
  osm_lon?: number | string | null;
  osm_node_type?: string | null;
  distance_m?: number | null;
}

export interface OsmGroupLinkLike {
  partner_node_id: string;
  partner_osm_lat?: number | null;
  partner_osm_lon?: number | null;
}

export interface StopLike {
  id?: number | string | null;
  sloid?: string | null;
  representative_sloid?: string | null;
  osm_node_id?: string | null;
  node_id?: string | null;
  stop_type?: string | null;
  match_status?: string | null;
  atlas_lat?: number | string | null;
  atlas_lon?: number | string | null;
  osm_lat?: number | string | null;
  osm_lon?: number | string | null;
  lat?: number | string | null;
  lon?: number | string | null;
  has_atlas_duplicate?: boolean | string | number | null;
  osm_node_type?: string | null;
  distance_m?: number | null;
  osm_matches?: readonly (OsmMatchRow | OsmMatchLike)[] | null;
  osm_two_sided_links?: readonly (OsmTwoSidedLink | OsmGroupLinkLike)[] | null;
  osm_group_partner?: OsmGroupPartner | OsmGroupLinkLike | null;
}

export type StopRowInput = StopData | ViewportStopRow | GtfsSloidMapAtlasStop | StopLike;

export interface StopEntityOptions {
  identifier?: string | number | null;
  position?: readonly [unknown, unknown] | null;
  status?: string | null;
  emphasis?: EntityEmphasis | string | null;
  popupRef?: EntityPopupRef | null;
}

export interface StopsAdapterOptions extends StopEntityOptions {
  showAtlas?: boolean;
  showOsm?: boolean;
}

export interface GtfsStopLike {
  stop_id: string;
  stop_lat?: number | null;
  stop_lon?: number | null;
  match_status?: string | null;
}

export interface GtfsMatchLike {
  sloid: string;
  stop_id: string;
  atlas_lat?: number | null;
  atlas_lon?: number | null;
  gtfs_stop_lat?: number | null;
  gtfs_stop_lon?: number | null;
  distance_m?: number | null;
}

export interface GtfsAdapterPayload {
  atlasStops?: readonly (GtfsSloidMapAtlasStop | StopLike)[] | null;
  gtfsStops?: readonly (GtfsSloidMapGtfsStop | GtfsStopLike)[] | null;
  matches?: readonly (GtfsSloidMapMatch | GtfsMatchLike)[] | null;
}

export interface RouteDirectionMember extends StopLike {
  stop_id: string;
}

export interface RouteDirectionGroup {
  uic_ref?: string | null;
  members?: readonly RouteDirectionMember[] | null;
}

export interface RouteDirectionLike {
  gtfs_uic_groups?: readonly RouteDirectionGroup[] | null;
  osm_uic_groups?: readonly RouteDirectionGroup[] | null;
}

const FALSE_STRINGS: ReadonlySet<string> = new Set([
  '',
  'false',
  '0',
  'none',
  'null',
  'undefined',
]);

const OSM_NODE_LABELS: Readonly<Record<string, EntityLabel>> = {
  platform: 'P',
  railway_station: 'S',
};

function isDuplicate(value: unknown): boolean {
  return value != null && !FALSE_STRINGS.has(String(value).trim().toLowerCase());
}

function firstIdentifier(
  ...values: readonly (string | number | null | undefined)[]
): string | number | undefined {
  return values.find((value) => value != null && value !== '') ?? undefined;
}

export function stopEntity(
  type: EntityType,
  stop: StopRowInput,
  options: StopEntityOptions = {},
): MapEntity | null {
  const row: StopLike = stop;
  const atlas = type === 'atlas';
  // OSM elements marked out of service (disused:*) and ATLAS stops marked inactive.
  const disused = !atlas && row.stop_type === 'osm_disused';
  const inactive = atlas && row.stop_type === 'atlas_inactive';
  const position: readonly [unknown, unknown] =
    options.position ??
    (atlas ? [row.atlas_lat ?? row.lat, row.atlas_lon ?? row.lon] : [row.osm_lat, row.osm_lon]);
  const identifier =
    options.identifier ??
    (atlas
      ? firstIdentifier(row.sloid, row.representative_sloid, row.id)
      : firstIdentifier(row.osm_node_id, row.node_id, row.id));
  const label: EntityLabel = atlas
    ? inactive
      ? 'I'
      : isDuplicate(row.has_atlas_duplicate)
        ? 'D'
        : null
    : disused
      ? 'U'
      : row.osm_node_type
        ? (OSM_NODE_LABELS[row.osm_node_type] ?? null)
        : null;

  return createEntity(type, identifier, position, {
    status: disused
      ? 'disused'
      : inactive
        ? 'inactive'
        : (options.status || row.match_status || row.stop_type),
    emphasis: options.emphasis,
    label,
    popupRef: options.popupRef ?? { id: row.id },
  });
}

interface SnapshotBuilder {
  add(entity: MapEntity | null): MapEntity | null;
  link(
    from: MapEntity | null,
    to: MapEntity | null,
    relationshipType?: RelationshipType,
    distanceM?: number | null,
  ): void;
  result(): EntitySnapshot;
}

function createSnapshotBuilder(): SnapshotBuilder {
  const entities = new Map<string, MapEntity>();
  const relationships = new Map<string, MapRelationship>();
  const sourcePositionsByKey = new Map<string, LatLngTuple>();

  return {
    add(entity: MapEntity | null): MapEntity | null {
      if (entity && !entities.has(entity.key)) {
        entities.set(entity.key, entity);
      }
      if (entity) {
        sourcePositionsByKey.set(entity.key, entity.sourcePosition);
      }
      return entity;
    },
    link(
      from: MapEntity | null,
      to: MapEntity | null,
      relationshipType: RelationshipType = 'stop_match',
      distanceM: number | null = null,
    ): void {
      if (!from || !to) return;
      sourcePositionsByKey.set(from.key, from.sourcePosition);
      sourcePositionsByKey.set(to.key, to.sourcePosition);
      const keys = [from.key, to.key].sort();
      const key = `${relationshipType}:${keys.join('|')}`;
      relationships.set(
        key,
        Object.freeze({
          key,
          fromKey: from.key,
          toKey: to.key,
          relationshipType,
          status: 'matched' as const,
          distanceM: distanceM ?? null,
        }),
      );
    },
    result(): EntitySnapshot {
      return {
        entities: [...entities.values()],
        relationships: [...relationships.values()],
        sourcePositionsByKey,
      };
    },
  };
}

export function stops(
  rows: readonly StopRowInput[] | null | undefined,
  options: StopsAdapterOptions = {},
): EntitySnapshot {
  const builder = createSnapshotBuilder();
  for (const rawStop of rows ?? []) {
    const stop: StopLike = rawStop;
    const atlas =
      stop.sloid ||
      stop.representative_sloid ||
      stop.stop_type === 'atlas_unmatched' ||
      stop.stop_type === 'atlas_inactive'
        ? stopEntity('atlas', stop, options)
        : null;
    if (options.showAtlas !== false) {
      builder.add(atlas);
    }

    const nestedMatches =
      Array.isArray(stop.osm_matches) && stop.osm_matches.length > 0 ? stop.osm_matches : null;
    if (nestedMatches) {
      for (const match of nestedMatches) {
        const merged: StopLike = {
          ...stop,
          ...match,
          id: match.osm_id || stop.id,
        };
        const osm = stopEntity('osm', merged, options);
        if (options.showOsm !== false) {
          builder.add(osm);
        }
        if (stop.stop_type === 'matched') {
          builder.link(atlas, osm, 'stop_match', match.distance_m ?? stop.distance_m ?? null);
        }
      }
    } else {
      const osm = stopEntity('osm', stop, options);
      if (options.showOsm !== false) {
        builder.add(osm);
      }
      if (stop.stop_type === 'matched') {
        builder.link(atlas, osm, 'stop_match', stop.distance_m ?? null);
      }
    }

    const osm = stopEntity('osm', stop, options);
    const links: readonly OsmGroupLinkLike[] = [
      ...(stop.osm_two_sided_links ?? []),
      ...(stop.osm_group_partner ? [stop.osm_group_partner] : []),
    ];
    for (const link of links) {
      builder.link(
        osm,
        createEntity('osm', link.partner_node_id, [link.partner_osm_lat, link.partner_osm_lon]),
        'group_link',
      );
    }
  }
  return builder.result();
}

export function gtfs(payload: GtfsAdapterPayload): EntitySnapshot {
  const builder = createSnapshotBuilder();
  for (const stop of payload.atlasStops ?? []) {
    builder.add(stopEntity('atlas', stop));
  }
  for (const stop of payload.gtfsStops ?? []) {
    builder.add(
      createEntity('gtfs', stop.stop_id, [stop.stop_lat, stop.stop_lon], {
        status: stop.match_status,
      }),
    );
  }
  const entities = new Map(builder.result().entities.map((entity) => [entity.key, entity]));
  for (const match of payload.matches ?? []) {
    const atlasEntity =
      entities.get(`atlas:${match.sloid}`) ??
      createEntity('atlas', match.sloid, [match.atlas_lat, match.atlas_lon]);
    const gtfsEntity =
      entities.get(`gtfs:${match.stop_id}`) ??
      createEntity('gtfs', match.stop_id, [match.gtfs_stop_lat, match.gtfs_stop_lon]);
    builder.link(atlasEntity, gtfsEntity, 'gtfs_identity', match.distance_m ?? null);
  }
  return builder.result();
}

export function topMatches(
  rows: readonly StopRowInput[],
  options?: StopsAdapterOptions,
): EntitySnapshot {
  const filtered = rows
    .filter((rawStop) => {
      const stop: StopLike = rawStop;
      return (
        stop.stop_type === 'matched' &&
        finitePosition(stop.atlas_lat, stop.atlas_lon) !== null &&
        finitePosition(stop.osm_lat, stop.osm_lon) !== null
      );
    })
    .map((stop): StopLike => ({ ...(stop as StopLike), osm_matches: [] }));
  return stops(filtered, options);
}

/**
 * Route stops carry their source id (sloid or OSM node), which the popup
 * endpoint resolves to a stop row. A GTFS variant calls at ATLAS stops.
 */
export function routeDirection(direction: RouteDirectionLike): EntitySnapshot {
  const builder = createSnapshotBuilder();
  const sides: readonly (readonly [readonly RouteDirectionGroup[] | null | undefined, EntityType])[] =
    [
      [direction.gtfs_uic_groups, 'atlas'],
      [direction.osm_uic_groups, 'osm'],
    ];
  for (const [groups, type] of sides) {
    for (const group of groups ?? []) {
      for (const member of group.members ?? []) {
        builder.add(
          stopEntity(type, member, {
            identifier: member.stop_id,
            position: [member.lat, member.lon],
            popupRef:
              type === 'atlas' ? { sloid: member.stop_id } : { osm_node_id: member.stop_id },
          }),
        );
      }
    }
  }
  return builder.result();
}

export const MapEntityAdapters = Object.freeze({
  stopEntity,
  stops,
  gtfs,
  topMatches,
  routeDirection,
});
