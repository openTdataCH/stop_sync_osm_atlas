import {
  cancelExport,
  ExportProgress,
} from '../../frontend/src/components/export-progress';
import {
  buildReportRequestParams,
  initReportGeneration,
  type ReportGenerationHandle,
} from '../../frontend/src/pages/report';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const OVERLAY = `
  <div id="reportLoadingOverlay" style="display: none;">
    <span id="overlayTitle"></span>
    <div id="reportProgressBar" class="progress-bar"></div>
    <strong id="progressText"></strong>
    <div id="progressCounters"><span id="entriesProcessed"></span> of <span id="totalEntries"></span></div>
    <div id="downloadSection" style="display: none;"></div>
    <div id="errorSection" style="display: none;"><span id="errorMessage"></span></div>
    <div id="progressControls"><button type="button" id="cancelReportBtn">Cancel</button></div>
  </div>`;

const EXPORT_FORM = `
  <form id="reportForm">
    <input type="radio" name="reportCategory" value="distance" id="categoryDistance" checked>
    <input type="radio" name="reportCategory" value="unmatched" id="categoryUnmatched">
    <input type="radio" name="reportCategory" value="problems" id="categoryProblems">
    <fieldset id="unmatchedOptions" hidden>
      <input type="checkbox" id="sourceAtlas" checked>
      <input type="checkbox" id="sourceOsm" checked>
    </fieldset>
    <div id="problemsOptions" hidden>
      <input type="checkbox" id="ptypeDistance" checked>
      <input type="checkbox" id="ptypeUnmatched" checked>
      <input type="checkbox" id="ptypeAttributes" checked>
      <input type="checkbox" id="ptypeContradictsRouteMatching" checked>
      <input type="checkbox" id="ptypeDuplicates" checked>
      <input type="checkbox" id="ptypeDisused" checked>
      <input type="checkbox" id="ptypeIdentifier" checked>
      <input type="checkbox" id="priority1" checked>
      <input type="checkbox" id="priority2" checked>
      <input type="checkbox" id="priority3" checked>
    </div>
    <select id="reportFormatModal">
      <option value="csv" selected>CSV</option>
      <option value="pdf">PDF</option>
    </select>
    <p id="pdfLimitWarning" style="display: none;">A PDF holds at most 2,000 entries.</p>
    <select id="sortOrderModal">
      <option value="operator_asc" selected>Operator (A -> Z)</option>
      <option value="operator_desc">Operator (Z -> A)</option>
      <option value="distance_desc">Distance, largest first</option>
      <option value="distance_asc">Distance, smallest first</option>
      <option value="priority_desc">Priority, highest first</option>
      <option value="priority_asc">Priority, lowest first</option>
    </select>
    <input type="radio" name="limitMode" value="all" id="limitAll" checked>
    <input type="radio" name="limitMode" value="upto" id="limitUpTo">
    <span id="limitModeLabelUpto">First</span>
    <input type="number" id="reportLimitModal" value="50" min="1" max="10000" disabled>
    <p id="limitHelpText">entries (max 10,000)</p>
    <input type="checkbox" id="includeAtlasCoords">
    <input type="checkbox" id="includeOsmCoords">
    <p id="selectionSummary"></p>
    <button type="submit">Download report</button>
  </form>`;

interface DeferredFetch {
  url: string;
  init: RequestInit | undefined;
  resolveJson: (payload: unknown, status?: number) => void;
  resolveDownload: (body: string, contentDisposition: string) => void;
  reject: (err: unknown) => void;
}

function makeJsonResponse(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: () => Promise.resolve(payload),
    text: () => Promise.resolve(JSON.stringify(payload)),
  } as unknown as Response;
}

function makeDownloadResponse(body: string, contentDisposition: string): Response {
  return {
    ok: true,
    status: 200,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === 'content-disposition' ? contentDisposition : '',
    },
    blob: () => Promise.resolve(new Blob([body])),
  } as unknown as Response;
}

function installDeferredFetch(): { requests: DeferredFetch[]; mock: jest.Mock } {
  const requests: DeferredFetch[] = [];
  const mock = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    return new Promise<Response>((resolve, reject) => {
      requests.push({
        url,
        init,
        resolveJson: (payload: unknown, status = 200) => resolve(makeJsonResponse(payload, status)),
        resolveDownload: (body: string, contentDisposition: string) =>
          resolve(makeDownloadResponse(body, contentDisposition)),
        reject,
      });
    });
  });
  window.fetch = mock as unknown as typeof window.fetch;
  return { requests, mock };
}

function parseJsonBody(init: RequestInit | undefined): Record<string, unknown> {
  return JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
}

describe('report request params', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <input type="radio" name="reportCategory" value="distance" id="categoryDistance">
      <input type="radio" name="reportCategory" value="unmatched" id="categoryUnmatched">
      <input type="radio" name="reportCategory" value="problems" id="categoryProblems" checked>
      <input type="radio" name="limitMode" value="all" id="limitAll" checked>
      <input type="radio" name="limitMode" value="upto" id="limitUpTo">
      <select id="sortOrderModal"><option value="priority_desc" selected>Priority</option></select>
      <select id="reportFormatModal"><option value="csv" selected>CSV</option></select>
      <input type="number" id="reportLimitModal" value="50">
      <input type="checkbox" id="includeAtlasCoords">
      <input type="checkbox" id="includeOsmCoords">
      <input type="checkbox" id="ptypeDistance" checked>
      <input type="checkbox" id="ptypeUnmatched" checked>
      <input type="checkbox" id="ptypeAttributes" checked>
      <input type="checkbox" id="ptypeContradictsRouteMatching" checked>
      <input type="checkbox" id="ptypeDuplicates" checked>
      <input type="checkbox" id="priority1" checked>
      <input type="checkbox" id="priority2" checked>
      <input type="checkbox" id="priority3" checked>
    `;
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  test('includes route contradiction problem type in problems export params', () => {
    const params = buildReportRequestParams();

    expect(params.report_type).toBe('problems');
    expect(params.problem_types?.split(',')).toEqual([
      'distance',
      'unmatched',
      'attributes',
      'contradicts_route_matching',
      'duplicates',
    ]);
    expect(params.priorities).toBe('1,2,3');
    expect(params.limit).toBe('all');
  });

  test('an unmatched export with no source ticked asks for both', () => {
    (document.getElementById('categoryUnmatched') as HTMLInputElement).checked = true;
    (document.getElementById('limitUpTo') as HTMLInputElement).checked = true;
    (document.getElementById('includeOsmCoords') as HTMLInputElement).checked = true;

    expect(buildReportRequestParams()).toEqual({
      limit: '50',
      sort: 'priority_desc',
      report_type: 'unmatched',
      format: 'csv',
      include_fields: 'osm_coords',
      sources: 'atlas,osm',
    });
  });

  test('includes selected ATLAS operators when dropdown provider has selections', () => {
    const params = buildReportRequestParams({ getSelection: () => ['SBB', 'VBZ'] });
    expect(params.atlas_operator).toBe('SBB,VBZ');
  });
});

describe('initReportGeneration & ?auto query param', () => {
  const originalFetch = window.fetch;
  let handle: ReportGenerationHandle | null = null;
  let requests: DeferredFetch[];

  beforeEach(() => {
    jest.useFakeTimers();
    window.history.replaceState(null, '', '/data');
    ({ requests } = installDeferredFetch());
  });

  afterEach(() => {
    handle?.destroy();
    handle = null;
    cancelExport();
    jest.clearAllTimers();
    jest.useRealTimers();
    window.fetch = originalFetch;
    window.history.replaceState(null, '', '/');
    document.body.innerHTML = '';
  });

  test('?auto&report_type=unmatched&limit=20 selects unmatched, enables limit mode upto, updates summary, and submits limit=20', () => {
    document.body.innerHTML = `${OVERLAY}${EXPORT_FORM}`;
    window.history.replaceState(null, '', '/data?auto&report_type=unmatched&limit=20');

    handle = initReportGeneration();

    const unmatchedRadio = document.getElementById('categoryUnmatched') as HTMLInputElement;
    const unmatchedOptions = document.getElementById('unmatchedOptions') as HTMLElement;
    const problemsOptions = document.getElementById('problemsOptions') as HTMLElement;
    const limitUpTo = document.getElementById('limitUpTo') as HTMLInputElement;
    const limitInput = document.getElementById('reportLimitModal') as HTMLInputElement;
    const sortSelect = document.getElementById('sortOrderModal') as HTMLSelectElement;

    expect(unmatchedRadio.checked).toBe(true);
    expect(unmatchedOptions.hidden).toBe(false);
    expect(problemsOptions.hidden).toBe(true);
    expect(sortSelect.querySelector<HTMLOptionElement>('option[value="distance_desc"]')?.disabled).toBe(true);
    expect(sortSelect.querySelector<HTMLOptionElement>('option[value="priority_desc"]')?.disabled).toBe(true);
    expect(limitUpTo.checked).toBe(true);
    expect(limitInput.disabled).toBe(false);
    expect(limitInput.value).toBe('20');
    expect(document.getElementById('selectionSummary')?.textContent).toBe(
      'Unmatched entries sorted by operator (ascending), first 20 entries',
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('/api/generate_report_async');
    expect(requests[0]?.init?.method).toBe('POST');
    expect(parseJsonBody(requests[0]?.init)).toEqual({
      limit: '20',
      sort: 'operator_asc',
      report_type: 'unmatched',
      format: 'csv',
      sources: 'atlas,osm',
    });
  });

  test('live input on #reportLimitModal updates summary and PDF format clamps limit to 2000', () => {
    document.body.innerHTML = `${OVERLAY}${EXPORT_FORM}`;
    handle = initReportGeneration();

    const limitUpTo = document.getElementById('limitUpTo') as HTMLInputElement;
    const limitInput = document.getElementById('reportLimitModal') as HTMLInputElement;
    const formatSelect = document.getElementById('reportFormatModal') as HTMLSelectElement;

    limitUpTo.checked = true;
    limitUpTo.dispatchEvent(new Event('change', { bubbles: true }));
    expect(limitInput.disabled).toBe(false);

    limitInput.value = '5000';
    limitInput.dispatchEvent(new Event('input'));
    expect(document.getElementById('selectionSummary')?.textContent).toBe(
      'Matched pairs sorted by operator (ascending), first 5000 entries',
    );

    formatSelect.value = 'pdf';
    formatSelect.dispatchEvent(new Event('change', { bubbles: true }));
    expect(limitInput.getAttribute('max')).toBe('2000');
    expect(limitInput.value).toBe('2000');
    expect(document.getElementById('pdfLimitWarning')?.style.display).toBe('');
    expect(document.getElementById('limitHelpText')?.textContent).toBe('entries (max 2,000)');
  });

  test('binds #downloadStatsSummaryBtn even without #reportForm and cleans up on destroy', () => {
    document.body.innerHTML = `${OVERLAY}<button id="downloadStatsSummaryBtn" type="button">Download PDF</button>`;
    handle = initReportGeneration();

    document.getElementById('downloadStatsSummaryBtn')?.click();
    expect(document.getElementById('overlayTitle')?.textContent).toBe('Generating Summary PDF');
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('/api/generate_report_async');
    expect(parseJsonBody(requests[0]?.init)).toEqual({ report_type: 'summary', format: 'pdf' });

    handle.destroy();
    document.getElementById('downloadStatsSummaryBtn')?.click();
    expect(requests).toHaveLength(1);
  });
});

describe('export progress overlay', () => {
  const originalFetch = window.fetch;
  const originalCreateObjectURL = window.URL.createObjectURL;
  const originalRevokeObjectURL = window.URL.revokeObjectURL;
  let requests: DeferredFetch[];

  beforeEach(() => {
    jest.useFakeTimers();
    document.body.innerHTML = OVERLAY;
    ({ requests } = installDeferredFetch());
  });

  afterEach(() => {
    cancelExport();
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    window.fetch = originalFetch;
    window.URL.createObjectURL = originalCreateObjectURL;
    window.URL.revokeObjectURL = originalRevokeObjectURL;
    document.body.innerHTML = '';
  });

  const overlay = (): HTMLElement => document.getElementById('reportLoadingOverlay')!;

  test('starts a task, polls it and downloads the finished file', async () => {
    window.URL.createObjectURL = jest.fn(() => 'blob:report');
    window.URL.revokeObjectURL = jest.fn();
    const clicks = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    try {
      ExportProgress.open('Generating Summary PDF');
      expect(overlay().style.display).toBe('');
      expect(document.getElementById('overlayTitle')?.textContent).toBe('Generating Summary PDF');

      ExportProgress.start({
        generateUrl: '/api/generate_report_async',
        params: { report_type: 'distance' },
        showCounters: true,
      });
      expect(requests[0]?.url).toBe('/api/generate_report_async');
      expect(requests[0]?.init?.method).toBe('POST');
      expect(parseJsonBody(requests[0]?.init)).toEqual({ report_type: 'distance' });
      requests[0]?.resolveJson({ task_id: 't1' });
      await flush();

      jest.advanceTimersByTime(1500);
      expect(requests[1]?.url).toBe('/api/exports/t1/progress');
      requests[1]?.resolveJson({ status: 'processing', processed: 5, total: 10 });
      await flush();
      expect(document.getElementById('entriesProcessed')?.textContent).toBe('5');
      expect(document.getElementById('progressCounters')?.style.display).toBe('');

      jest.advanceTimersByTime(1500);
      requests[2]?.resolveJson({ status: 'completed', processed: 10, total: 10 });
      await flush();
      expect(document.getElementById('progressText')?.textContent).toBe('Complete!');
      expect(document.getElementById('downloadSection')?.style.display).toBe('');

      jest.advanceTimersByTime(500);
      expect(requests[3]?.url).toBe('/api/exports/t1/download');
      expect(requests[3]?.init?.method).toBe('GET');
      requests[3]?.resolveDownload('a,b', 'attachment; filename="report.csv"');
      await flush();
      expect(clicks).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(1000);
      expect(overlay().style.display).toBe('none');
      // Polling stopped with the completed task (start + 2 polls + 1 download).
      expect(requests).toHaveLength(4);
    } finally {
      clicks.mockRestore();
    }
  });

  test('a refused start says why, and Cancel stops the task on the server', async () => {
    ExportProgress.open();
    ExportProgress.start({ generateUrl: '/api/docs/generate_pdf_async', params: {} });
    requests[0]?.resolveJson({ error: 'Too many requests' }, 429);
    await flush();
    expect(document.getElementById('errorMessage')?.textContent).toMatch(
      /^Error starting task: Rate limit exceeded/,
    );

    ExportProgress.open();
    ExportProgress.start({ generateUrl: '/api/docs/generate_pdf_async', params: {} });
    requests[1]?.resolveJson({ task_id: 'doc' });
    await flush();
    document.getElementById('cancelReportBtn')?.click();
    expect(requests[2]?.url).toBe('/api/exports/doc/cancel');
    expect(requests[2]?.init?.method).toBe('POST');
    requests[2]?.resolveJson({ status: 'cancelled' });
    await flush();
    expect(overlay().style.display).toBe('none');
    jest.advanceTimersByTime(3000);
    expect(requests).toHaveLength(3);
  });
});
