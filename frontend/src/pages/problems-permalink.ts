/**
 * Shareable URLs for the Problem Identification Page.
 *
 * The query string holds the filters and the stop of the entry on screen:
 *   `?problem_type=distance,unmatched&priority=1&atlas_operator=SBB&bbox=<w,s,e,n>&sloid=<sloid>&osm=node|way/<id>`
 * A matched pair is named by both identifiers, an unmatched stop by its own,
 * and a duplicate group by one member.
 */
import type { StopData } from '../../types/api';
import { parseOsmElementRef, toPublicOsmParam, toStoredOsmId } from '../shared/osm';
import {
  buildSearch,
  copyLink,
  encodeParams,
  pageUrl,
  parseCsvParam,
  replaceUrl,
} from '../shared/permalinks';
import { formatArea, parseArea } from './problems-area';
import {
  isProblemDuplicateGroup,
  isProblemsPageTypeKey,
  PROBLEMS_PAGE_TYPES,
  ProblemsState,
  type AreaBounds,
  type ProblemEntry,
  type ProblemItem,
  type ProblemsPageTypeKey,
} from './problems-state';

const FILTER_KEYS = ['problem_type', 'priority', 'atlas_operator', 'bbox'] as const;
const STOP_KEYS = ['sloid', 'osm'] as const;
export const ALL_KEYS: readonly string[] = [...FILTER_KEYS, ...STOP_KEYS];
const PRIORITIES = ['1', '2', '3'] as const;
const PUBLIC_OSM_PATTERN = /^(node|way)\/\d+$/i;

export interface ProblemFocus {
  sloid: string | null;
  osm_node_id: string | null;
}

export interface ParsedProblemPermalink {
  problemTypes: ProblemsPageTypeKey[];
  priorities: string[];
  atlasOperators: string[];
  area: AreaBounds | null;
  focus: ProblemFocus | null;
  invalidStop: boolean;
}

export interface EntryStopParams {
  sloid?: string | null;
  osm?: string | null;
}

/**
 * Parse filters and focus stop from a query string. Unknown filter values are
 * dropped; the focus uses the stored identifiers (`"way_<id>"` for ways).
 */
export function parse(search: string): ParsedProblemPermalink {
  const params = new URLSearchParams(search);
  const rawTypes = parseCsvParam(params, 'problem_type').filter(isProblemsPageTypeKey);
  let problemTypes: ProblemsPageTypeKey[] =
    rawTypes.length === PROBLEMS_PAGE_TYPES.length
      ? []
      : PROBLEMS_PAGE_TYPES.filter((type) => rawTypes.includes(type));
  if (problemTypes.length === PROBLEMS_PAGE_TYPES.length) {
    problemTypes = [];
  }

  const rawPriorities = parseCsvParam(params, 'priority');
  const priorities = PRIORITIES.filter((priority) => rawPriorities.includes(priority));
  const atlasOperators = parseCsvParam(params, 'atlas_operator');

  const sloid = (params.get('sloid') ?? '').trim();
  const rawOsm = (params.get('osm') ?? '').trim();
  const osmRef = PUBLIC_OSM_PATTERN.test(rawOsm) ? parseOsmElementRef(rawOsm) : null;
  const storedOsmId = osmRef ? toStoredOsmId(rawOsm) : null;

  const focus: ProblemFocus | null =
    sloid || storedOsmId
      ? {
          sloid: sloid || null,
          osm_node_id: storedOsmId,
        }
      : null;

  const hasStopParam = params.has('sloid') || params.has('osm');

  return {
    problemTypes,
    priorities,
    atlasOperators,
    area: parseArea(params.get('bbox')),
    focus,
    invalidStop: hasStopParam && !focus,
  };
}

/**
 * The stop that names an entry (an array of problems at one place).
 */
export function entryStopParams(entry: ProblemEntry | null | undefined): EntryStopParams {
  const first = entry?.[0];
  if (!first) return {};

  if (isProblemDuplicateGroup(first) && first.members.length > 0) {
    // Duplicate groups: the representative SLOID of an ATLAS group, the first node of an OSM group.
    const firstMember = first.members[0];
    if (first.group_type === 'atlas') {
      return { sloid: first.sloid || firstMember?.sloid || null };
    }
    return { osm: toPublicOsmParam(firstMember?.osm_node_id) };
  }

  const stop = first as StopData;
  return {
    sloid: stop.sloid || null,
    osm: toPublicOsmParam(stop.osm_node_id),
  };
}

function rowsOf(problem: ProblemItem): readonly StopData[] {
  if (isProblemDuplicateGroup(problem) && problem.members.length > 0) {
    return problem.members;
  }
  return [problem as StopData];
}

export function entryMatchesFocus(
  entry: ProblemEntry | null | undefined,
  focus: ProblemFocus,
): boolean {
  return (entry ?? []).some((problem) =>
    rowsOf(problem).some(
      (row) =>
        (!focus.sloid || row.sloid === focus.sloid) &&
        (!focus.osm_node_id ||
          (row.osm_node_id != null && String(row.osm_node_id) === focus.osm_node_id)),
    ),
  );
}

function currentQuery(): string {
  const params: Record<string, string | null | undefined> = {
    problem_type: ProblemsState.getSelectedProblemTypes().join(','),
    priority: ProblemsState.getSelectedPriorities().join(','),
    atlas_operator: ProblemsState.getSelectedAtlasOperators().join(','),
    bbox: formatArea(ProblemsState.getArea()),
    ...entryStopParams(ProblemsState.getCurrentEntryProblems()),
  };
  return encodeParams(params);
}

function currentSearch(): string {
  return buildSearch(window.location.search, ALL_KEYS, currentQuery());
}

/**
 * Writes the current filters and entry to the URL; called whenever either changes.
 */
export function sync(): void {
  replaceUrl({ search: currentSearch() });
}

export function copyCurrentLink(button: HTMLElement): Promise<boolean> {
  return copyLink(button, pageUrl(currentSearch(), ''));
}

export const ProblemsPermalink = Object.freeze({
  ALL_KEYS,
  parse,
  entryStopParams,
  entryMatchesFocus,
  sync,
  copyCurrentLink,
});
