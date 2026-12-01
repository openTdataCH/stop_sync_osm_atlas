/**
 * Canonical catalog of stop problem types, display labels, DOM IDs, icons, and doc links.
 *
 * Kept in sync with `backend/services/problem_filters.py::VISIBLE_PROBLEM_TYPES`,
 * `templates/pages/problems.html`, and `/docs/stop_problems`.
 */
import { sourceIdLabel } from './utils';

export type ProblemTypeKey =
  | 'attributes'
  | 'contradicts_route_matching'
  | 'distance'
  | 'duplicates'
  | 'unmatched'
  | 'disused'
  | 'identifier';

export const ALL_PROBLEM_TYPES: readonly ProblemTypeKey[] = [
  'attributes',
  'contradicts_route_matching',
  'distance',
  'duplicates',
  'unmatched',
  'disused',
  'identifier',
] as const;

export function isProblemTypeKey(value: string): value is ProblemTypeKey {
  return (ALL_PROBLEM_TYPES as readonly string[]).includes(value);
}

export interface ProblemTypeMeta {
  key: ProblemTypeKey;
  label: string;
  shortLabel: string;
  checkboxId: string;
  countElementId: string;
  iconClass: string;
  docsAnchor: string;
  docsUrl: string;
}

const STATIC_META: Readonly<
  Record<ProblemTypeKey, Omit<ProblemTypeMeta, 'label' | 'shortLabel'>>
> = {
  attributes: {
    key: 'attributes',
    checkboxId: 'filterProblemTypeAttributes',
    countElementId: 'typeCountAttributes',
    iconClass: 'fas fa-tags',
    docsAnchor: 'attribute-problems',
    docsUrl: '/docs/stop_problems#attribute-problems',
  },
  contradicts_route_matching: {
    key: 'contradicts_route_matching',
    checkboxId: 'filterProblemTypeContradictsRouteMatching',
    countElementId: 'typeCountContradictsRouteMatching',
    iconClass: 'fas fa-route',
    docsAnchor: 'contradicts-route-matching-problems',
    docsUrl: '/docs/stop_problems#contradicts-route-matching-problems',
  },
  distance: {
    key: 'distance',
    checkboxId: 'filterProblemTypeDistance',
    countElementId: 'typeCountDistance',
    iconClass: 'fas fa-ruler-horizontal',
    docsAnchor: 'distance-problems',
    docsUrl: '/docs/stop_problems#distance-problems',
  },
  duplicates: {
    key: 'duplicates',
    checkboxId: 'filterProblemTypeDuplicates',
    countElementId: 'typeCountDuplicates',
    iconClass: 'fas fa-clone',
    docsAnchor: 'duplicate-problems',
    docsUrl: '/docs/stop_problems#duplicate-problems',
  },
  unmatched: {
    key: 'unmatched',
    checkboxId: 'filterProblemTypeUnmatched',
    countElementId: 'typeCountUnmatched',
    iconClass: 'fas fa-unlink',
    docsAnchor: 'unmatched-problems',
    docsUrl: '/docs/stop_problems#unmatched-problems',
  },
  disused: {
    key: 'disused',
    checkboxId: 'filterProblemTypeDisused',
    countElementId: 'typeCountDisused',
    iconClass: 'fas fa-ban',
    docsAnchor: 'disused-problems',
    docsUrl: '/docs/stop_problems#disused-problems',
  },
  identifier: {
    key: 'identifier',
    checkboxId: 'filterProblemTypeIdentifier',
    countElementId: 'typeCountIdentifier',
    iconClass: 'fas fa-fingerprint',
    docsAnchor: 'identifier-problems',
    docsUrl: '/docs/stop_problems#identifier-problems',
  },
};

export function getProblemTypeLabel(type: string): string {
  switch (type) {
    case 'attributes':
      return 'Attributes';
    case 'contradicts_route_matching':
      return 'Contradicts Route Matching';
    case 'distance':
      return 'Distance';
    case 'duplicates':
      return 'Duplicates';
    case 'unmatched':
      return 'Unmatched';
    case 'disused':
      return 'Disused OSM';
    case 'identifier':
      return `OSM ${sourceIdLabel()}`;
    default:
      return String(type || '')
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (letter) => letter.toUpperCase());
  }
}

export function getProblemTypeMeta(type: ProblemTypeKey): ProblemTypeMeta {
  const label = getProblemTypeLabel(type);
  return {
    ...STATIC_META[type],
    label,
    shortLabel: label,
  };
}
