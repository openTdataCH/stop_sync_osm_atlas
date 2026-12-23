/* eslint-disable */
// AUTO-GENERATED from quality/api_schemas/*.schema.json
// Do not edit by hand — run `npm run generate:api-types`.

// --- exports.schema.json ---
export interface ExportStartResponse {
  task_id: string;
  status?: string;
}

export interface ExportProgressResponse {
  status: "starting" | "processing" | "finalizing" | "completed" | "error" | "cancelled";
  processed?: number | null;
  total?: number | null;
  eta?: number | null;
  error?: string | null;
  created_at?: string | null;
}

export interface ExportCancelResponse {
  status: "cancelled";
}

export interface DocsPartialResponse {
  content_html: string;
  header_html?: string;
  active_slug?: string;
  active_section?: string | null;
  title?: string;
  canonical_url?: string | null;
  prev_page?: ({
    slug: string;
    title?: string;
  }) | null;
  next_page?: ({
    slug: string;
    title?: string;
  }) | null;
}

// --- pipeline_status.schema.json ---
export interface PipelinePhaseHistoryEntry {
  phase: string;
  started_at?: string | null;
  finished_at?: string | null;
  duration_seconds?: number | null;
  status?: string | null;
}

export interface PipelineStageSpec {
  id: string;
  parent_id?: string | null;
  phase?: string | null;
  order?: number;
  label: string;
  description?: string | null;
}

export interface PipelineStageState {
  status: string;
  started_at?: string | null;
  finished_at?: string | null;
  duration_seconds?: number | null;
  processed?: number | null;
  total?: number | null;
  error?: string | null;
  reason?: string | null;
}

export interface PipelineStatusResponse {
  status: string;
  phase: string;
  message: string;
  processed?: number | null;
  total?: number | null;
  eta_seconds?: number | null;
  run_id?: string | null;
  trigger?: string | null;
  started_at?: string | null;
  phase_started_at?: string | null;
  phase_history?: PipelinePhaseHistoryEntry[];
  phase_outcomes?: Record<string, string>;
  progress_schema_version?: number;
  stage_plan?: PipelineStageSpec[];
  stage_states?: Record<string, PipelineStageState>;
  updated_at?: string | null;
  finished_at?: string | null;
  last_success_at?: string | null;
  last_error?: string | null;
  warnings?: string[];
  dataset_published?: boolean;
  failed_phase?: string | null;
  failed_stage?: string | null;
  last_pipeline_data_import_ended_at?: string | null;
  next_run_at?: string | null;
  last_scheduled_run_started_at?: string | null;
  data_warning?: string | null;
}

// --- problems.schema.json ---
export interface ProblemDuplicateGroup {
  id: string;
  problem: "duplicates";
  group_type: "osm" | "atlas";
  uic_ref?: string | null;
  atlas_lat?: number | null;
  atlas_lon?: number | null;
  osm_lat?: number | null;
  osm_lon?: number | null;
  osm_local_ref?: string | null;
  sloid?: string | null;
  atlas_designation?: string | null;
  priority: number;
  members: StopData[];
}

export interface ProblemsPageResponse {
  problems: (ProblemDuplicateGroup | StopData)[];
  total: number;
  problem_count: number;
  page: number;
  limit: number;
  focus_found?: boolean;
}

export type ProblemStatsResponse = Record<string, {
    all: number;
  }>;

// --- quality.schema.json ---
export interface QualityCheckResult {
  name: string;
  status: string;
  command?: string[];
  returncode?: number;
  duration_seconds?: number;
  message?: string;
}

export interface QualityModuleReport {
  tests: {
    status: string;
    count?: number;
    skipped?: number;
    missing_files?: string[];
  };
  coverage: {
    status: string;
    lines?: number | null;
    branches?: number | null;
    missing_files?: string[];
    errors?: string[];
  };
  duplication: {
    status: string;
    count?: number;
    new?: number;
  };
  architecture: {
    status: string;
    violations?: ({
      module?: string;
      file?: string;
      line?: number;
      import?: string;
    })[];
  };
}

export interface QualityFileCoverage {
  lines?: number | null;
  branches?: number | null;
}

export interface QualityReport {
  schema_version: number;
  generated_at?: string;
  completeness: string;
  revision?: {
    app?: string | null;
    engine?: string | null;
  };
  checks?: QualityCheckResult[];
  tools?: Record<string, string>;
  modules: Record<string, QualityModuleReport>;
  files?: Record<string, QualityFileCoverage>;
}

export interface CodeMapModule {
  id: string;
  repository: string;
  title: string;
  responsibility?: string;
  dependencies?: string[];
  tests?: string[];
}

export interface CodeMapFile {
  id: string;
  module: string;
  lines?: number;
  symbols?: number;
}

export interface CodeMapSymbol {
  id: string;
  name: string;
  file: string;
  line: number;
  unused?: boolean;
}

export interface CodeMapLink {
  source: string;
  target: string;
  kind: string;
  count: number;
}

export interface CodeMapInterfaceEntry {
  id: string;
  name: string;
  file: string;
  line: number;
  used_by: string[];
}

export interface CodeMapRoute {
  pattern: string;
  methods: string[];
  endpoint: string;
  symbol?: string;
  file: string;
  line: number;
  requested_by: string[];
  linked_by: string[];
}

export interface CodeMapClone {
  files: string[];
  lines?: number | null;
  locations: ({
    file: string;
    start: number;
    end: number;
  })[];
}

export interface CodeMapContract {
  id: string;
  title: string;
  producers: string[];
  consumers: string[];
}

export interface CodeMapBlindSpots {
  unmatched?: ({
    file: string;
    line: number;
    kind: string;
    reference: string;
  })[];
  dynamic?: ({
    file: string;
    line: number;
    kind: string;
    expression: string;
  })[];
  shared_names?: ({
    name: string;
    symbols: string[];
  })[];
}

export interface CodeMap {
  schema_version: number;
  generated_at?: string;
  limitations?: string[];
  modules: CodeMapModule[];
  contracts?: CodeMapContract[];
  files: CodeMapFile[];
  interface?: Record<string, CodeMapInterfaceEntry[]>;
  routes?: CodeMapRoute[];
  symbols?: CodeMapSymbol[];
  clones?: CodeMapClone[];
  symbol_links?: CodeMapLink[];
  blind_spots?: CodeMapBlindSpots;
  links: CodeMapLink[];
}

export interface DataFlowNode {
  id: string;
  label: string;
  column: "trigger" | "ui_engine" | "contract" | "service" | "store";
  kind: "workflow" | "ui_module" | "engine_stage" | "http_route" | "cli_contract" | "service" | "table" | "file" | "export";
  module?: string | null;
  files?: string[];
  tables?: string[];
  queries?: string[];
  guardrails?: string[];
  hits?: number;
}

export interface DataFlowEdge {
  id: string;
  source: string;
  target: string;
  label: string;
  kind: "ui_request" | "handler" | "db_read" | "db_write" | "file_read" | "file_write" | "async_task" | "pipeline_contract";
  workflows: string[];
  count: number;
}

export interface DataFlowStep {
  id: string;
  label: string;
  summary?: string | null;
  screenshot?: string | null;
  page?: string | null;
  nodes: string[];
  edges: string[];
}

export interface DataFlowSweep {
  id: string;
  title: string;
  summary?: string | null;
  backs_workflow?: string | null;
  cases_checked?: number | null;
  status: "pass" | "fail" | "unknown";
}

export interface DataFlowWorkflow {
  id: string;
  title: string;
  summary?: string | null;
  invariants?: string[];
  group: "pipeline" | "ui";
  steps: DataFlowStep[];
  nodes: string[];
  edges: string[];
  files: string[];
  duration_ms?: number | null;
  status?: "pass" | "fail" | "unknown";
}

export interface DataFlowBlindSpots {
  unexercised_routes: string[];
  unexercised_tables: string[];
  unexercised_files: string[];
}

export interface DataFlowReport {
  schema_version: 1;
  generated_at: string;
  workflows: DataFlowWorkflow[];
  sweeps?: DataFlowSweep[];
  nodes: DataFlowNode[];
  edges: DataFlowEdge[];
  hubs: string[];
  blind_spots: DataFlowBlindSpots;
}

export interface WorkflowCoverageFile {
  file: string;
  module: string;
  quadrant: "Q1_verified_core" | "Q2_under_guarded_live" | "Q3_defensive_guard" | "Q4_dead_or_unexercised";
  e2e_lines_hit: number;
  unit_lines_hit: number;
  total_lines: number;
  e2e_pct: number | null;
  unit_pct: number | null;
  workflows: string[];
}

export interface WorkflowCoverageSummary {
  Q1_verified_core: number;
  Q2_under_guarded_live: number;
  Q3_defensive_guard: number;
  Q4_dead_or_unexercised: number;
}

export interface WorkflowCoverageReport {
  schema_version: 1;
  generated_at: string;
  summary: WorkflowCoverageSummary;
  files: WorkflowCoverageFile[];
}

export type QualityApiResponse = ({
  available: false;
  revision: string | null;
  reason: string;
}) | ({
  available: true;
  revision: string | null;
  running_revision: string | null;
  source: "ci" | "local";
  run_url: string | null;
  source_urls: {
    app: string;
    engine: string;
    [key: string]: string;
  };
  report: QualityReport | null;
  code_map: CodeMap;
  data_flows?: DataFlowReport | null;
  workflow_coverage?: WorkflowCoverageReport | null;
  shot_base_url?: string | null;
});

// --- routes.schema.json ---
export interface ComparisonStopPartner {
  stop_id: string;
  lat?: number | null;
  lon?: number | null;
}

export interface ComparisonStopCall {
  id?: number | null;
  position?: number | null;
  stop_sequence?: number | null;
  stop_label: string;
  stop_ids: string[];
  source_id?: string | null;
  uic_ref?: string | null;
  lat?: number | null;
  lon?: number | null;
  stop_type?: string;
  partners?: ComparisonStopPartner[];
}

export interface ComparisonRow {
  gtfs: ComparisonStopCall | null;
  osm: ComparisonStopCall | null;
  match_type: string | null;
  same_station?: boolean;
}

export interface ItineraryMetadata {
  id: number;
  family_id: number;
  route_id: string;
  route_name: string;
  display_name: string;
  direction_id?: string | null;
  source_itinerary_id?: string | null;
  is_matched: boolean;
  label?: string;
  matched_with?: ItineraryMetadata[];
  stop_ratio?: number | null;
  percentage?: number | null;
  matched_stop_count?: number;
}

export interface RouteComparisonResponse {
  gtfs: ItineraryMetadata | null;
  osm: ItineraryMetadata | null;
  rows: ComparisonRow[];
  matched_stop_count: number;
  gtfs_stop_count: number;
  osm_stop_count: number;
  stop_ratio: number | null;
  percentage: number | null;
  direction_status: "match" | "conflict" | "unknown";
  is_saved_match: boolean;
}

export interface RouteComparisonOptionsResponse {
  items: ItineraryMetadata[];
  page: number;
  pages: number;
  total: number;
}

export interface RouteVariantSummary {
  key: string;
  name: string;
  direction_id: string | null;
  stop_count: number | null;
}

export interface RouteVariantEntry {
  direction_id: string | null;
  gtfs: RouteVariantSummary | null;
  osm: RouteVariantSummary | null;
}

export interface RouteVariantsResponse {
  route_id: string;
  variants: RouteVariantEntry[];
  selected: ({
    gtfs?: RouteVariantSummary | null;
    osm?: RouteVariantSummary | null;
  }) | null;
  bounds: [[number, number], [number, number]] | null;
}

export interface GtfsSloidSummaryResponse {
  algorithm_version?: string | null;
  total_gtfs_stops: number;
  matched_gtfs_stops: number;
  unmatched_gtfs_stops: number;
  gtfs_coverage_percent: number;
  total_atlas_stops: number;
  matched_atlas_stops: number;
  unmatched_atlas_stops: number;
  atlas_coverage_percent: number;
  assignments?: Record<string, number>;
  match_methods?: ({
    value: string;
    label: string;
    count?: number | null;
  })[];
}

export interface GtfsSloidMapGtfsStop {
  stop_id: string;
  stop_name?: string | null;
  uic_number?: string | null;
  local_ref?: string | null;
  normalized_local_ref?: string | null;
  stop_lat: number | null;
  stop_lon: number | null;
  match_status: "matched" | "unmatched";
  matched_sloid_count: number;
}

export interface GtfsSloidMapAtlasStop {
  sloid: string;
  uic_ref?: string | null;
  atlas_designation?: string | null;
  atlas_designation_official?: string | null;
  atlas_business_org_abbr?: string | null;
  atlas_lat: number | null;
  atlas_lon: number | null;
  match_status: "matched" | "unmatched";
  matched_gtfs_count: number;
  has_atlas_duplicate: boolean;
}

export interface GtfsSloidMapMatch {
  stop_id: string;
  sloid: string;
  match_method: string | null;
  distance_m: number | null;
  gtfs_stop_lat: number | null;
  gtfs_stop_lon: number | null;
  atlas_lat: number | null;
  atlas_lon: number | null;
}

export interface GtfsSloidMapResponse {
  gtfs_stops: GtfsSloidMapGtfsStop[];
  atlas_stops: GtfsSloidMapAtlasStop[];
  matches: GtfsSloidMapMatch[];
  meta: {
    zoom: number;
    detail_zoom?: number;
    detail_limit?: number;
    overview_limit?: number;
    overview_mode?: boolean;
    requested_limit?: number | string | null;
    includes_matches?: boolean;
    gtfs_capped: boolean;
    atlas_capped: boolean;
    gtfs_returned: number;
    atlas_returned: number;
    matches_returned: number;
    filter_statuses?: string[];
    match_methods?: string[];
  };
}

export interface GtfsSloidSearchResponse {
  search: {
    kind: "sloid" | "uic" | "gtfs_stop_id";
    value: string;
  };
  targets: ({
    entity_type: "gtfs" | "atlas";
    identifier: string;
    lat: number | null;
    lon: number | null;
  })[];
}

export type GtfsSloidPopupResponse = ({
  entity_type: "gtfs";
  stop_id: string;
  stop_name?: string | null;
  uic_number?: string | null;
  local_ref?: string | null;
  normalized_local_ref?: string | null;
  stop_lat?: number | null;
  stop_lon?: number | null;
  matched_sloid_count: number;
  candidate_atlas_count: number;
  routes_gtfs: RouteSummary[];
  matched_sloids: ({
    sloid: string;
    atlas_designation?: string | null;
    atlas_designation_official?: string | null;
    atlas_business_org_abbr?: string | null;
    atlas_lat?: number | null;
    atlas_lon?: number | null;
    match_method?: string | null;
    distance_m?: number | null;
    routes_gtfs?: RouteSummary[];
  })[];
  candidate_atlas: ({
    sloid: string;
    atlas_designation?: string | null;
    atlas_designation_official?: string | null;
    atlas_business_org_abbr?: string | null;
    atlas_lat?: number | null;
    atlas_lon?: number | null;
  })[];
}) | ({
  entity_type: "atlas";
  sloid: string;
  uic_ref?: string | null;
  atlas_designation?: string | null;
  atlas_designation_official?: string | null;
  atlas_business_org_abbr?: string | null;
  atlas_lat?: number | null;
  atlas_lon?: number | null;
  matched_gtfs_count: number;
  same_uic_gtfs_count: number;
  routes_gtfs: RouteSummary[];
  matched_gtfs: ({
    stop_id: string;
    stop_name?: string | null;
    local_ref?: string | null;
    normalized_local_ref?: string | null;
    stop_lat?: number | null;
    stop_lon?: number | null;
    match_method?: string | null;
    distance_m?: number | null;
    routes_gtfs?: RouteSummary[];
  })[];
  same_uic_gtfs: ({
    stop_id: string;
    stop_name?: string | null;
    local_ref?: string | null;
    normalized_local_ref?: string | null;
    stop_lat?: number | null;
    stop_lon?: number | null;
  })[];
});

// --- stops.schema.json ---
export interface RouteSummary {
  route_id?: string | null;
  route_name_short?: string | null;
  route_name_long?: string | null;
  direction_id?: string | number | null;
  ref?: string | null;
  name?: string | null;
  relation_id?: string | number | null;
  route?: string | null;
  network?: string | null;
  operator?: string | null;
}

export interface OsmGroupPartner {
  partner_node_id: string;
  group_type?: string | null;
  partner_osm_lat?: number | null;
  partner_osm_lon?: number | null;
}

export interface OsmTwoSidedLink {
  partner_node_id: string;
  partner_osm_lat?: number | null;
  partner_osm_lon?: number | null;
  is_middle?: boolean;
  partner_is_middle?: boolean;
}

export interface ViewportStopRow {
  id: number;
  sloid?: string | null;
  stop_type: string;
  match_type?: string | null;
  osm_node_id?: string | null;
  atlas_lat?: number | null;
  atlas_lon?: number | null;
  osm_lat?: number | null;
  osm_lon?: number | null;
  distance_m?: number | null;
  lat?: number | null;
  lon?: number | null;
  has_atlas_duplicate?: boolean;
  osm_node_type?: string | null;
  osm_group_partner?: OsmGroupPartner;
  osm_two_sided_links?: OsmTwoSidedLink[];
}

export type ViewportDataResponse = ViewportStopRow[] | ({
  stops: ViewportStopRow[];
  meta: {
    offset: number;
    limit: number | null;
    returned: number;
    has_more: boolean;
  };
});

export interface OsmMatchRow {
  osm_id?: number | null;
  osm_node_id?: string | null;
  osm_local_ref?: string | null;
  osm_network?: string | null;
  osm_operator?: string | null;
  osm_public_transport?: string | null;
  osm_railway?: string | null;
  osm_amenity?: string | null;
  osm_aerialway?: string | null;
  osm_name?: string | null;
  osm_uic_name?: string | null;
  osm_uic_ref?: string | null;
  osm_operator_wikidata?: string | null;
  osm_network_wikidata?: string | null;
  osm_lat?: number | null;
  osm_lon?: number | null;
  distance_m?: number | null;
  match_type?: string | null;
  has_osm_duplicate?: boolean;
  osm_node_type?: string | null;
  osm_tags?: Record<string, string | number | boolean | null> | null;
  routes_osm?: RouteSummary[];
}

export interface AtlasMatchRow {
  id?: number | null;
  sloid?: string | null;
  uic_ref?: string | null;
  atlas_designation?: string | null;
  atlas_designation_official?: string | null;
  atlas_inactive_reason?: string | null;
  atlas_business_org_abbr?: string | null;
  atlas_lat?: number | null;
  atlas_lon?: number | null;
  distance_m?: number | null;
  match_type?: string | null;
  routes_gtfs?: RouteSummary[];
}

export interface StopData {
  id: number | string;
  sloid?: string | null;
  stop_type: string;
  match_type?: string | null;
  is_osm_node?: boolean;
  atlas_lat?: number | null;
  atlas_lon?: number | null;
  atlas_business_org_abbr?: string | null;
  atlas_operator?: string | null;
  osm_lat?: number | null;
  osm_lon?: number | null;
  osm_network?: string | null;
  osm_operator?: string | null;
  osm_operator_wikidata?: string | null;
  osm_network_wikidata?: string | null;
  osm_public_transport?: string | null;
  osm_railway?: string | null;
  osm_amenity?: string | null;
  osm_aerialway?: string | null;
  distance_m?: number | null;
  atlas_designation?: string | null;
  atlas_designation_official?: string | null;
  atlas_inactive_reason?: string | null;
  uic_ref?: string | null;
  osm_node_id?: string | null;
  osm_local_ref?: string | null;
  osm_name?: string | null;
  osm_uic_name?: string | null;
  osm_uic_ref?: string | null;
  has_atlas_duplicate?: boolean;
  has_osm_duplicate?: boolean;
  representative_sloid?: string | null;
  duplicate_group_sloids?: string[] | null;
  duplicate_group_node_ids?: string[] | null;
  osm_node_type?: string | null;
  osm_lifecycle?: string | null;
  osm_tags?: Record<string, string | number | boolean | null> | null;
  routes_gtfs?: RouteSummary[];
  routes_osm?: RouteSummary[];
  osm_matches?: OsmMatchRow[];
  atlas_matches?: AtlasMatchRow[];
  osm_group_partner?: OsmGroupPartner;
  osm_two_sided_links?: OsmTwoSidedLink[];
  problem?: string | null;
  priority?: number | null;
  stop_id?: number | null;
  lat?: number | null;
  lon?: number | null;
}

export interface OsmStopPopupData {
  id: number | string;
  sloid?: string | null;
  stop_type: string;
  match_type?: string | null;
  is_osm_node: true;
  atlas_lat?: number | null;
  atlas_lon?: number | null;
  atlas_business_org_abbr?: string | null;
  atlas_operator?: string | null;
  osm_lat?: number | null;
  osm_lon?: number | null;
  osm_network?: string | null;
  osm_operator?: string | null;
  osm_operator_wikidata?: string | null;
  osm_network_wikidata?: string | null;
  osm_public_transport?: string | null;
  osm_railway?: string | null;
  osm_amenity?: string | null;
  osm_aerialway?: string | null;
  distance_m?: number | null;
  atlas_designation?: string | null;
  atlas_designation_official?: string | null;
  atlas_inactive_reason?: string | null;
  uic_ref?: string | null;
  osm_node_id?: string | null;
  osm_local_ref?: string | null;
  osm_name?: string | null;
  osm_uic_name?: string | null;
  osm_uic_ref?: string | null;
  has_atlas_duplicate?: boolean;
  has_osm_duplicate?: boolean;
  representative_sloid?: string | null;
  duplicate_group_sloids?: string[] | null;
  duplicate_group_node_ids?: string[] | null;
  osm_node_type?: string | null;
  osm_lifecycle?: string | null;
  osm_tags?: Record<string, string | number | boolean | null> | null;
  routes_gtfs?: RouteSummary[];
  routes_osm?: RouteSummary[];
  atlas_matches?: AtlasMatchRow[];
  osm_group_partner?: OsmGroupPartner;
  osm_two_sided_links?: OsmTwoSidedLink[];
  problem?: string | null;
  priority?: number | null;
  stop_id?: number | null;
  lat?: number | null;
  lon?: number | null;
}

export interface AtlasStopPopupData {
  id: number | string;
  sloid?: string | null;
  stop_type: string;
  match_type?: string | null;
  is_osm_node?: false;
  atlas_lat?: number | null;
  atlas_lon?: number | null;
  atlas_business_org_abbr?: string | null;
  atlas_operator?: string | null;
  osm_lat?: number | null;
  osm_lon?: number | null;
  osm_network?: string | null;
  osm_operator?: string | null;
  osm_operator_wikidata?: string | null;
  osm_network_wikidata?: string | null;
  osm_public_transport?: string | null;
  osm_railway?: string | null;
  osm_amenity?: string | null;
  osm_aerialway?: string | null;
  distance_m?: number | null;
  atlas_designation?: string | null;
  atlas_designation_official?: string | null;
  atlas_inactive_reason?: string | null;
  uic_ref?: string | null;
  osm_node_id?: string | null;
  osm_local_ref?: string | null;
  osm_name?: string | null;
  osm_uic_name?: string | null;
  osm_uic_ref?: string | null;
  has_atlas_duplicate?: boolean;
  has_osm_duplicate?: boolean;
  representative_sloid?: string | null;
  duplicate_group_sloids?: string[] | null;
  duplicate_group_node_ids?: string[] | null;
  osm_node_type?: string | null;
  osm_lifecycle?: string | null;
  osm_tags?: Record<string, string | number | boolean | null> | null;
  routes_gtfs?: RouteSummary[];
  routes_osm?: RouteSummary[];
  osm_matches?: OsmMatchRow[];
  osm_group_partner?: OsmGroupPartner;
  osm_two_sided_links?: OsmTwoSidedLink[];
  problem?: string | null;
  priority?: number | null;
  stop_id?: number | null;
  lat?: number | null;
  lon?: number | null;
}

export interface StopPopupResponse {
  stop: OsmStopPopupData | AtlasStopPopupData;
}

export interface FocusedStopResponse {
  stop: StopData;
  center_lat: number;
  center_lon: number;
  popup_view_type: "atlas" | "osm";
}

export interface OperatorsListResponse {
  operators: string[];
  total: number;
}

export interface SearchSuggestEntry {
  kind: "station" | "atlas" | "osm";
  value: string;
  ref: string;
  name: string;
  side: "source" | "osm";
  matched_name?: string | null;
  stops?: number;
  stop_type?: string;
}

export interface SearchSuggestResponse {
  query: string;
  results: SearchSuggestEntry[];
}

export interface GlobalStatsResponse {
  total_atlas_stops: number;
  matched_atlas_stops: number;
  total_osm_stops: number;
  matched_osm_stops: number;
  total_osm_nodes: number;
  matched_osm_nodes: number;
  matched_pairs_count: number;
  unmatched_entities_count: number;
}

export interface LookupSourceStop {
  sloid: string;
  name?: string | null;
  designation?: string | null;
  uic_ref?: string | null;
  operator?: string | null;
  lat?: number | null;
  lon?: number | null;
  map_url?: string;
}

export interface LookupOsmStop {
  id: string;
  url?: string;
  name?: string | null;
  uic_ref?: string | null;
  local_ref?: string | null;
  operator?: string | null;
  network?: string | null;
  lat?: number | null;
  lon?: number | null;
  tags?: Record<string, string | number | boolean | null> | null;
  map_url?: string;
}

export interface LookupResultRow {
  stop_type: string;
  match_type?: string | null;
  distance_m?: number | null;
  source: LookupSourceStop | null;
  osm: LookupOsmStop | null;
  problems: ({
    type: string;
    priority: number | null;
  })[];
}

export interface LookupResponse {
  query: Record<string, string>;
  source_label: string;
  snapshot: ({
    run_id?: string | null;
    generated_at?: string | null;
    attribution?: string | null;
  }) | null;
  count: number;
  truncated: boolean;
  results: LookupResultRow[];
}
