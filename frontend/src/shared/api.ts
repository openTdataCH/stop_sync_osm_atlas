/**
 * Typed HTTP gateway backed by the Single-Source Schema Triangle
 * (quality/api_schemas/*.schema.json -> frontend/types/api.d.ts).
 */
import type {
  ExportCancelResponse,
  ExportProgressResponse,
  ExportStartResponse,
  FocusedStopResponse,
  GlobalStatsResponse,
  GtfsSloidMapResponse,
  GtfsSloidPopupResponse,
  GtfsSloidSearchResponse,
  GtfsSloidSummaryResponse,
  LookupResponse,
  OperatorsListResponse,
  PipelineStatusResponse,
  ProblemsPageResponse,
  ProblemStatsResponse,
  QualityApiResponse,
  RouteComparisonOptionsResponse,
  RouteComparisonResponse,
  RouteVariantsResponse,
  SearchSuggestResponse,
  StopData,
  StopPopupResponse,
  ViewportDataResponse,
} from '../../types/api';
import { fetchJson, type FetchJsonOptions, type QueryParams } from './utils';

export interface ApiGetEndpoints {
  '/api/quality': QualityApiResponse;
  '/api/system/pipeline_status': PipelineStatusResponse;
  '/api/global_stats': GlobalStatsResponse;
  '/api/data': ViewportDataResponse;
  '/api/stop_popup': StopPopupResponse;
  '/api/top_matches': StopData[];
  '/api/random_stop': FocusedStopResponse;
  '/api/stop_by_id': FocusedStopResponse;
  '/api/lookup': LookupResponse;
  '/api/search/suggest': SearchSuggestResponse;
  '/api/atlas_operators': OperatorsListResponse;
  '/api/osm_operators': OperatorsListResponse;
  '/api/osm_operator_wikidata': OperatorsListResponse;
  '/api/osm_route_operators': OperatorsListResponse;
  '/api/problems': ProblemsPageResponse;
  '/api/problems/stats': ProblemStatsResponse;
  '/api/routes/comparison': RouteComparisonResponse;
  '/api/routes/comparison/options': RouteComparisonOptionsResponse;
  '/api/routes/variants': RouteVariantsResponse;
  '/api/routes/gtfs-stop-id-sloid/summary': GtfsSloidSummaryResponse;
  '/api/routes/gtfs-stop-id-sloid/map': GtfsSloidMapResponse;
  '/api/routes/gtfs-stop-id-sloid/search': GtfsSloidSearchResponse;
  '/api/routes/gtfs-stop-id-sloid/popup': GtfsSloidPopupResponse;
}

export interface ApiPostEndpoints {
  '/api/generate_report_async': ExportStartResponse;
  '/api/docs/generate_pdf_async': ExportStartResponse;
}

export function fetchApi<K extends keyof ApiGetEndpoints>(
  path: K,
  params?: QueryParams | URLSearchParams | null,
  options?: Omit<FetchJsonOptions, 'method' | 'body'>,
): Promise<ApiGetEndpoints[K]> {
  return fetchJson<ApiGetEndpoints[K]>(path, params, options);
}

export function postApi<K extends keyof ApiPostEndpoints>(
  path: K,
  body: unknown,
  options?: Omit<FetchJsonOptions, 'method' | 'body'>,
): Promise<ApiPostEndpoints[K]> {
  return fetchJson<ApiPostEndpoints[K]>(path, null, {
    ...options,
    method: 'POST',
    body,
  });
}

export function fetchExportProgress(
  taskId: string,
  options?: Omit<FetchJsonOptions, 'method' | 'body'>,
): Promise<ExportProgressResponse> {
  return fetchJson<ExportProgressResponse>(
    `/api/exports/${encodeURIComponent(taskId)}/progress`,
    null,
    options,
  );
}

export function cancelExportTask(
  taskId: string,
  options?: Omit<FetchJsonOptions, 'method' | 'body'>,
): Promise<ExportCancelResponse> {
  return fetchJson<ExportCancelResponse>(
    `/api/exports/${encodeURIComponent(taskId)}/cancel`,
    null,
    { ...options, method: 'POST' },
  );
}
