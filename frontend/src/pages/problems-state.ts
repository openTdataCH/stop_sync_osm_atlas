/**
 * Centralized typed state store and problem-type catalog for the Problems page.
 *
 * UI lifecycle internals (IntersectionObserver, keyboard hint timers) are owned
 * by `problems-ui.ts` rather than stored here.
 */
import type * as Leaflet from 'leaflet';
import type { ProblemDuplicateGroup, StopData } from '../../types/api';
import {
  ALL_PROBLEM_TYPES,
  getProblemTypeLabel,
  getProblemTypeMeta,
  isProblemTypeKey,
  type ProblemTypeKey,
  type ProblemTypeMeta,
} from '../shared/problem-types';

export type ProblemItem = ProblemDuplicateGroup | StopData;
export type ProblemEntry = ProblemItem[];
export type AreaBounds = [west: number, south: number, east: number, north: number];

export type ProblemsPageTypeKey = ProblemTypeKey;
export type ProblemsPageTypeMeta = ProblemTypeMeta;

export const PROBLEMS_PAGE_SIZE = 100;
export const PROBLEMS_PAGE_TYPES: readonly ProblemsPageTypeKey[] = ALL_PROBLEM_TYPES;
export const isProblemsPageTypeKey = isProblemTypeKey;
export const getProblemsPageTypeLabel = getProblemTypeLabel;
export const getProblemsPageTypeMeta = getProblemTypeMeta;

export function isProblemDuplicateGroup(
  item: ProblemItem | null | undefined,
): item is ProblemDuplicateGroup {
  return Boolean(
    item &&
      item.problem === 'duplicates' &&
      'members' in item &&
      Array.isArray(item.members),
  );
}

export interface ProblemsStore {
  getArea(): AreaBounds | null;
  setArea(value: AreaBounds | null): void;

  getProblemMap(): Leaflet.Map | null;
  setProblemMap(map: Leaflet.Map | null): void;

  getProblemMarkersLayer(): Leaflet.LayerGroup | null;
  setProblemMarkersLayer(layer: Leaflet.LayerGroup | null): void;

  getProblemLinesLayer(): Leaflet.LayerGroup | null;
  setProblemLinesLayer(layer: Leaflet.LayerGroup | null): void;

  getContextMarkersLayer(): Leaflet.LayerGroup | null;
  setContextMarkersLayer(layer: Leaflet.LayerGroup | null): void;

  getAllProblems(): ProblemItem[];
  setAllProblems(problems: readonly ProblemItem[]): void;
  addProblems(problems: readonly ProblemItem[]): void;
  clearAllProblems(): void;

  getProblemsByEntry(): ProblemEntry[];
  setProblemsByEntry(grouped: ProblemEntry[]): void;

  getCurrentEntryProblems(): ProblemEntry;
  setCurrentEntryProblems(problems: ProblemEntry): void;

  getCurrentProblemIndex(): number;
  setCurrentProblemIndex(index: number): void;

  getCurrentEntryProblemIndex(): number;
  setCurrentEntryProblemIndex(index: number): void;

  getCurrentProblem(): ProblemItem | null;
  setCurrentProblem(problem: ProblemItem | null): void;

  getSelectedProblemTypes(): ProblemsPageTypeKey[];
  setSelectedProblemTypes(types: readonly string[]): void;

  getSelectedAtlasOperators(): string[];
  setSelectedAtlasOperators(operators: readonly string[]): void;

  getSelectedPriorities(): string[];
  setSelectedPriorities(priorities: readonly string[]): void;

  getCurrentPage(): number;
  setCurrentPage(page: number): void;

  getFirstLoadedPage(): number;
  setFirstLoadedPage(page: number): void;

  getEntryNumberOffset(): number;
  setEntryNumberOffset(offset: number): void;

  getTotalProblems(): number;
  setTotalProblems(total: number): void;

  getProblemCount(): number;
  setProblemCount(count: number): void;

  getIsLoadingMore(): boolean;
  setIsLoadingMore(loading: boolean): void;

  getShowContext(): boolean;
  setShowContext(show: boolean): void;

  resetPaginationState(): void;
  resetNavigationState(): void;
  resetAll(): void;
}

export function createProblemsStore(): ProblemsStore {
  let problemMap: Leaflet.Map | null = null;
  let problemMarkersLayer: Leaflet.LayerGroup | null = null;
  let problemLinesLayer: Leaflet.LayerGroup | null = null;
  let contextMarkersLayer: Leaflet.LayerGroup | null = null;

  let allProblems: ProblemItem[] = [];
  let problemsByEntry: ProblemEntry[] = [];
  let currentEntryProblems: ProblemEntry = [];

  let currentProblemIndex = -1;
  let currentEntryProblemIndex = 0;
  let currentProblem: ProblemItem | null = null;

  let selectedProblemTypes: ProblemsPageTypeKey[] = [];
  let selectedAtlasOperators: string[] = [];
  let selectedPriorities: string[] = [];
  let area: AreaBounds | null = null;

  let currentPage = 1;
  let firstLoadedPage = 1;
  let entryNumberOffset = 0;
  let totalProblems = 0;
  let problemCount = 0;
  let isLoadingMore = false;

  let showContext = true;

  function resetNavigationState(): void {
    currentProblemIndex = -1;
    currentEntryProblemIndex = 0;
    currentProblem = null;
  }

  function resetPaginationState(): void {
    allProblems = [];
    problemsByEntry = [];
    currentEntryProblems = [];
    currentPage = 1;
    firstLoadedPage = 1;
    entryNumberOffset = 0;
    totalProblems = 0;
    problemCount = 0;
    isLoadingMore = false;
    resetNavigationState();
  }

  function resetAll(): void {
    problemMap = null;
    problemMarkersLayer = null;
    problemLinesLayer = null;
    contextMarkersLayer = null;
    selectedProblemTypes = [];
    selectedAtlasOperators = [];
    selectedPriorities = [];
    area = null;
    showContext = true;
    resetPaginationState();
  }

  return {
    getArea: () => area,
    setArea: (value) => {
      area = value;
    },

    getProblemMap: () => problemMap,
    setProblemMap: (map) => {
      problemMap = map;
    },

    getProblemMarkersLayer: () => problemMarkersLayer,
    setProblemMarkersLayer: (layer) => {
      problemMarkersLayer = layer;
    },

    getProblemLinesLayer: () => problemLinesLayer,
    setProblemLinesLayer: (layer) => {
      problemLinesLayer = layer;
    },

    getContextMarkersLayer: () => contextMarkersLayer,
    setContextMarkersLayer: (layer) => {
      contextMarkersLayer = layer;
    },

    getAllProblems: () => allProblems,
    setAllProblems: (problems) => {
      allProblems = Array.isArray(problems) ? [...problems] : [];
    },
    addProblems: (problems) => {
      if (Array.isArray(problems) && problems.length > 0) {
        allProblems = allProblems.concat(problems);
      }
    },
    clearAllProblems: () => {
      allProblems = [];
    },

    getProblemsByEntry: () => problemsByEntry,
    setProblemsByEntry: (grouped) => {
      problemsByEntry = Array.isArray(grouped) ? grouped : [];
    },

    getCurrentEntryProblems: () => currentEntryProblems,
    setCurrentEntryProblems: (problems) => {
      currentEntryProblems = Array.isArray(problems) ? problems : [];
    },

    getCurrentProblemIndex: () => currentProblemIndex,
    setCurrentProblemIndex: (index) => {
      currentProblemIndex = index;
    },

    getCurrentEntryProblemIndex: () => currentEntryProblemIndex,
    setCurrentEntryProblemIndex: (index) => {
      currentEntryProblemIndex = index;
    },

    getCurrentProblem: () => currentProblem,
    setCurrentProblem: (problem) => {
      currentProblem = problem;
    },

    getSelectedProblemTypes: () => selectedProblemTypes,
    setSelectedProblemTypes: (types) => {
      selectedProblemTypes = Array.isArray(types)
        ? types.filter(isProblemsPageTypeKey)
        : [];
    },

    getSelectedAtlasOperators: () => selectedAtlasOperators,
    setSelectedAtlasOperators: (operators) => {
      selectedAtlasOperators = Array.isArray(operators) ? [...operators] : [];
    },

    getSelectedPriorities: () => selectedPriorities,
    setSelectedPriorities: (priorities) => {
      selectedPriorities = Array.isArray(priorities) ? [...priorities] : [];
    },

    getCurrentPage: () => currentPage,
    setCurrentPage: (page) => {
      currentPage = page;
    },

    getFirstLoadedPage: () => firstLoadedPage,
    setFirstLoadedPage: (page) => {
      firstLoadedPage = page;
    },

    getEntryNumberOffset: () => entryNumberOffset,
    setEntryNumberOffset: (offset) => {
      entryNumberOffset = offset;
    },

    getTotalProblems: () => totalProblems,
    setTotalProblems: (total) => {
      totalProblems = total;
    },

    getProblemCount: () => problemCount,
    setProblemCount: (count) => {
      problemCount = count;
    },

    getIsLoadingMore: () => isLoadingMore,
    setIsLoadingMore: (loading) => {
      isLoadingMore = loading;
    },

    getShowContext: () => showContext,
    setShowContext: (show) => {
      showContext = show;
    },

    resetPaginationState,
    resetNavigationState,
    resetAll,
  };
}

export const ProblemsState: ProblemsStore = createProblemsStore();
