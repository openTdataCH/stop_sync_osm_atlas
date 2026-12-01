/**
 * Shared OpenStreetMap element identifier parsing and URL construction.
 *
 * Stored OSM IDs use `"<digits>"` for nodes and `"way_<digits>"` for ways.
 * Public URLs and permalinks use `"node/<digits>"` and `"way/<digits>"`.
 */

export interface OsmElementRef {
  type: 'node' | 'way';
  id: string;
}

/**
 * Parse stored (`"123"`, `"way_456"`), public (`"node/123"`, `"way/456"`), or prefixed (`"osm:123"`) OSM IDs.
 */
export function parseOsmElementRef(raw: string | number | null | undefined): OsmElementRef | null {
  if (raw == null) return null;
  const text = String(raw).trim();
  if (!text) return null;

  const wayUnderscore = /^way_(\d+)$/i.exec(text);
  if (wayUnderscore?.[1]) {
    return { type: 'way', id: wayUnderscore[1] };
  }

  const slashForm = /^(node|way)\/(\d+)$/i.exec(text);
  if (slashForm?.[1] && slashForm[2]) {
    return { type: slashForm[1].toLowerCase() as 'node' | 'way', id: slashForm[2] };
  }

  const digits = /^(\d+)$/.exec(text);
  if (digits?.[1]) {
    return { type: 'node', id: digits[1] };
  }

  return null;
}

/**
 * Convert any valid OSM ref to the database/API stored form (`"123"` or `"way_456"`).
 */
export function toStoredOsmId(raw: string | number | null | undefined): string | null {
  const parsed = parseOsmElementRef(raw);
  if (!parsed) return null;
  return parsed.type === 'way' ? `way_${parsed.id}` : parsed.id;
}

/**
 * Convert any valid OSM ref to the public permalink form (`"node/123"` or `"way/456"`).
 */
export function toPublicOsmParam(raw: string | number | null | undefined): string | null {
  const parsed = parseOsmElementRef(raw);
  if (!parsed) return null;
  return `${parsed.type}/${parsed.id}`;
}

export function buildOsmBrowseUrl(raw: string | number | null | undefined): string | null {
  const parsed = parseOsmElementRef(raw);
  if (!parsed) return null;
  return `https://www.openstreetmap.org/${parsed.type}/${parsed.id}`;
}

export function buildOsmEditorUrl(
  raw: string | number | null | undefined,
  editor: 'id' | 'josm' = 'id',
): string | null {
  const parsed = parseOsmElementRef(raw);
  if (!parsed) return null;
  if (editor === 'josm') {
    const prefix = parsed.type === 'way' ? 'w' : 'n';
    return `http://127.0.0.1:8111/load_object?objects=${prefix}${parsed.id}`;
  }
  return `https://www.openstreetmap.org/edit?editor=id&${parsed.type}=${parsed.id}`;
}
