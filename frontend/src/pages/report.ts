/**
 * Data page export form (templates/pages/data.html) and summary PDF export button.
 * The progress overlay itself lives in components/export-progress.ts.
 */
import { openExportOverlay, startExport } from '../components/export-progress';
import { OperatorDropdown } from '../components/operator-dropdown';
import { byId, setShown, setText } from '../shared/dom';

export interface OperatorSelectionProvider {
  getSelection(): string[];
}

export interface ReportExportParams {
  report_type: string;
  format: string;
  limit?: string;
  sort?: string;
  atlas_operator?: string;
  include_fields?: string;
  sources?: string;
  problem_types?: string;
  priorities?: string;
}

export interface ReportRequestParams extends ReportExportParams {
  limit: string;
  sort: string;
}

export interface ReportGenerationHandle {
  destroy(): void;
  buildParams(): ReportRequestParams;
  startExport(params?: ReportExportParams, title?: string): void;
}

const PROBLEM_TYPE_CHECKBOXES: ReadonlyArray<readonly [id: string, value: string]> = [
  ['ptypeDistance', 'distance'],
  ['ptypeUnmatched', 'unmatched'],
  ['ptypeAttributes', 'attributes'],
  ['ptypeContradictsRouteMatching', 'contradicts_route_matching'],
  ['ptypeDuplicates', 'duplicates'],
  ['ptypeDisused', 'disused'],
  ['ptypeIdentifier', 'identifier'],
];

const CATEGORY_NAMES: Readonly<Record<string, string>> = {
  distance: 'Matched pairs',
  unmatched: 'Unmatched entries',
  problems: 'Problems',
};

function reportFieldValue(selector: string): string | undefined {
  const field = document.querySelector<HTMLInputElement | HTMLSelectElement>(selector);
  return field ? field.value : undefined;
}

function isReportBoxChecked(id: string): boolean {
  const box = byId<HTMLInputElement>(id);
  return Boolean(box?.checked);
}

/**
 * Collects the active export form selections into the `/api/generate_report_async` request body.
 */
export function buildReportRequestParams(
  dropdown?: OperatorSelectionProvider | null,
): ReportRequestParams {
  const category = reportFieldValue('input[name="reportCategory"]:checked') || 'distance';
  const limitMode = reportFieldValue('input[name="limitMode"]:checked') || 'all';
  const selectedSort =
    reportFieldValue('#sortOrderModal') ||
    (category === 'distance' ? 'distance_desc' : 'operator_asc');
  const selectedFormat = reportFieldValue('#reportFormatModal') || 'pdf';

  const params: ReportRequestParams = {
    limit: limitMode === 'all' ? 'all' : reportFieldValue('#reportLimitModal') || '50',
    sort: selectedSort,
    report_type: category,
    format: selectedFormat,
  };

  if (dropdown) {
    const ops = dropdown.getSelection();
    if (ops.length > 0) {
      params.atlas_operator = ops.join(',');
    }
  }

  const includeFields: string[] = [];
  if (isReportBoxChecked('includeAtlasCoords')) includeFields.push('atlas_coords');
  if (isReportBoxChecked('includeOsmCoords')) includeFields.push('osm_coords');
  if (includeFields.length > 0) {
    params.include_fields = includeFields.join(',');
  }

  if (category === 'unmatched') {
    let sources: string[] = [];
    if (isReportBoxChecked('sourceAtlas')) sources.push('atlas');
    if (isReportBoxChecked('sourceOsm')) sources.push('osm');
    if (sources.length === 0) {
      sources = ['atlas', 'osm'];
    }
    params.sources = sources.join(',');
  } else if (category === 'problems') {
    const ptypes = PROBLEM_TYPE_CHECKBOXES.filter(([id]) => isReportBoxChecked(id)).map(
      ([, value]) => value,
    );
    if (ptypes.length > 0) {
      params.problem_types = ptypes.join(',');
    }

    const priorities = ['1', '2', '3'].filter((priority) =>
      isReportBoxChecked(`priority${priority}`),
    );
    if (priorities.length > 0) {
      params.priorities = priorities.join(',');
    }
  }

  return params;
}

/**
 * Starts a Data page export in the progress overlay.
 */
export function startReportExport(params: ReportExportParams, title?: string): void {
  openExportOverlay(title);
  startExport({
    generateUrl: '/api/generate_report_async',
    params: { ...params },
    showCounters: params.report_type !== 'summary',
  });
}

/**
 * Initializes the Data page export form, summary PDF trigger, and optional `?auto` launch.
 */
export function initReportGeneration(): ReportGenerationHandle {
  const cleanups: Array<() => void> = [];
  let operatorDropdown: OperatorDropdown | null = null;
  let destroyed = false;

  const buildParams = (): ReportRequestParams => buildReportRequestParams(operatorDropdown);
  const triggerExport = (params?: ReportExportParams, title?: string): void => {
    startReportExport(params ?? buildParams(), title);
  };

  const summaryBtn = byId('downloadStatsSummaryBtn');
  if (summaryBtn) {
    const onSummaryClick = (): void => {
      startReportExport({ report_type: 'summary', format: 'pdf' }, 'Generating Summary PDF');
    };
    summaryBtn.addEventListener('click', onSummaryClick);
    cleanups.push(() => {
      summaryBtn.removeEventListener('click', onSummaryClick);
    });
  }

  const form = byId<HTMLFormElement>('reportForm');
  if (form) {
    if (byId('atlasOperatorFilterReports')) {
      operatorDropdown = new OperatorDropdown('#atlasOperatorFilterReports', {
        placeholder: 'Select operators...',
        multiple: true,
      });
      cleanups.push(() => {
        operatorDropdown?.destroy();
        operatorDropdown = null;
      });
    }

    const sortSelect = byId<HTMLSelectElement>('sortOrderModal');
    const limitInput = byId<HTMLInputElement>('reportLimitModal');
    const formatSelect = byId<HTMLSelectElement>('reportFormatModal');

    const syncLimitInputDisabled = (): void => {
      if (limitInput) {
        limitInput.disabled = reportFieldValue('input[name="limitMode"]:checked') !== 'upto';
      }
    };

    // Toggle sections and valid sort options based on category selection.
    const updateCategoryVisibility = (): void => {
      const cat = reportFieldValue('input[name="reportCategory"]:checked');
      setShown(byId('unmatchedOptions'), cat === 'unmatched', 'hidden');
      setShown(byId('problemsOptions'), cat === 'problems', 'hidden');
      if (!sortSelect) return;

      // Constrain sort options by category: distance sorts only for matched
      // pairs, priority sorts only for problems.
      Array.from(sortSelect.options).forEach((option) => {
        const hidden =
          (option.value.startsWith('priority_') && cat !== 'problems') ||
          (option.value.startsWith('distance_') && cat !== 'distance');
        option.disabled = hidden;
        option.style.display = hidden ? 'none' : '';
      });

      // If current value is disabled, reset to a valid default.
      const selected = sortSelect.options[sortSelect.selectedIndex];
      if (selected?.disabled) {
        sortSelect.value =
          cat === 'distance'
            ? 'distance_desc'
            : cat === 'problems'
              ? 'priority_desc'
              : 'operator_asc';
      }
    };

    // Update helper text and summary reflecting the current selection.
    const updateSortHelpAndSummary = (): void => {
      const cat = reportFieldValue('input[name="reportCategory"]:checked');
      const sort = sortSelect?.value ?? '';
      const mode = reportFieldValue('input[name="limitMode"]:checked');
      const limit = limitInput?.value ?? '';

      if (!cat || !sort) return;

      // Label: "Top" when sorting by distance/priority desc, else "First"
      const isTop = sort === 'distance_desc' || sort === 'priority_desc';
      setText(byId('limitModeLabelUpto'), isTop ? 'Top' : 'First');

      const categoryName = CATEGORY_NAMES[cat] ?? '';
      let sortName = '';
      if (sort.startsWith('operator_')) sortName = 'operator';
      if (sort.startsWith('distance_')) sortName = 'distance';
      if (sort.startsWith('priority_')) sortName = 'priority';
      const direction = sort.endsWith('_asc') ? 'ascending' : 'descending';

      let summary = `${categoryName} sorted by ${sortName} (${direction})`;
      if (mode === 'upto') {
        summary += `, ${isTop ? 'top' : 'first'} ${limit || 'N'} entries`;
      }
      setText(byId('selectionSummary'), summary);
    };

    const updateFormatConstraints = (): void => {
      const isPdf = reportFieldValue('#reportFormatModal') === 'pdf';
      const max = isPdf ? 2000 : 10000;
      if (limitInput) {
        limitInput.setAttribute('max', String(max));
        if (isPdf && Number.parseInt(limitInput.value, 10) > max) {
          limitInput.value = String(max);
        }
      }
      setText(byId('limitHelpText'), `entries (max ${max.toLocaleString('en-US')})`);
      setShown(byId('pdfLimitWarning'), isPdf);
    };

    const onFormChange = (event: Event): void => {
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement) {
        if (target.name === 'reportCategory') updateCategoryVisibility();
        if (target.name === 'limitMode') syncLimitInputDisabled();
        if (target.id === 'reportFormatModal') updateFormatConstraints();
      }
      updateSortHelpAndSummary();
    };

    const onLimitUpdate = (): void => {
      updateSortHelpAndSummary();
    };

    const onFormSubmit = (event: Event): void => {
      event.preventDefault();
      triggerExport();
    };

    form.addEventListener('change', onFormChange);
    form.addEventListener('submit', onFormSubmit);
    if (limitInput) {
      limitInput.addEventListener('input', onLimitUpdate);
      limitInput.addEventListener('change', onLimitUpdate);
    }

    cleanups.push(() => {
      form.removeEventListener('change', onFormChange);
      form.removeEventListener('submit', onFormSubmit);
      if (limitInput) {
        limitInput.removeEventListener('input', onLimitUpdate);
        limitInput.removeEventListener('change', onLimitUpdate);
      }
    });

    updateCategoryVisibility();
    syncLimitInputDisabled();
    updateFormatConstraints();
    updateSortHelpAndSummary();

    // Optional: direct link with `?auto` pre-fills and submits the export form.
    const query = new URLSearchParams(window.location.search);
    if (query.has('auto')) {
      const reportType = query.get('report_type');
      if (reportType) {
        const categoryRadio =
          Array.from(form.querySelectorAll<HTMLInputElement>('input[name="reportCategory"]')).find(
            (input) => input.value === reportType,
          ) ?? null;
        if (categoryRadio) {
          categoryRadio.checked = true;
        }
      }

      updateCategoryVisibility();

      const format = query.get('format');
      if (format && formatSelect) {
        formatSelect.value = format;
      }

      const sort = query.get('sort');
      if (sort && sortSelect) {
        const option = Array.from(sortSelect.options).find(
          (candidate) => candidate.value === sort && !candidate.disabled,
        );
        if (option) {
          sortSelect.value = sort;
        }
      }

      const limit = query.get('limit');
      if (limit) {
        if (limit === 'all') {
          const allRadio =
            form.querySelector<HTMLInputElement>('input[name="limitMode"][value="all"]') ??
            byId<HTMLInputElement>('limitAll');
          if (allRadio) allRadio.checked = true;
          syncLimitInputDisabled();
        } else {
          const uptoRadio =
            form.querySelector<HTMLInputElement>('input[name="limitMode"][value="upto"]') ??
            byId<HTMLInputElement>('limitUpTo') ??
            byId<HTMLInputElement>('limitModeUpTo');
          if (uptoRadio) uptoRadio.checked = true;
          if (limitInput) {
            limitInput.disabled = false;
            limitInput.value = limit;
          }
        }
      }

      updateFormatConstraints();
      updateSortHelpAndSummary();
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    }
  }

  return {
    buildParams,
    startExport: triggerExport,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      cleanups.reverse().forEach((fn) => fn());
    },
  };
}
