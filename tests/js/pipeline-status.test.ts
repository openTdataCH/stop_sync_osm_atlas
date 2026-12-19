import type { PipelineStatusResponse } from '../../frontend/types/api';
import {
  initPipelineStatus,
  type PipelineStatusHandle,
} from '../../frontend/src/shared/pipeline-status';

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: jest.fn(() => Promise.resolve(body)),
  } as unknown as Response);
}

async function settle(): Promise<void> {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
}

describe('pipeline status polling', () => {
  const originalFetch = window.fetch;
  let updates: PipelineStatusResponse[] = [];
  let handle: PipelineStatusHandle | null = null;

  const recordUpdate = (event: CustomEvent<PipelineStatusResponse>): void => {
    updates.push(event.detail);
  };

  beforeEach(() => {
    jest.useFakeTimers();
    updates = [];
    document.body.innerHTML = '';
    document.addEventListener('pipeline-status:update', recordUpdate);
  });

  afterEach(() => {
    handle?.destroy();
    handle = null;
    document.removeEventListener('pipeline-status:update', recordUpdate);
    jest.clearAllTimers();
    jest.useRealTimers();
    window.fetch = originalFetch;
    delete window.initialPipelineStatus;
    delete window.latestPipelineStatus;
    delete window.bootstrap;
  });

  test('applies the fetched status and polls again at the running interval', async () => {
    const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(() =>
      jsonResponse({ status: 'running', phase: 'matching', message: '' }),
    );
    window.fetch = fetchMock;
    handle = initPipelineStatus();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const firstCall = fetchMock.mock.calls[0];
    expect(firstCall?.[0]).toBe('/api/system/pipeline_status');
    expect(firstCall?.[1]?.cache).toBe('no-store');
    expect(firstCall?.[1]?.signal?.aborted).toBe(false);

    await settle();
    expect(updates).toEqual([{ status: 'running', phase: 'matching', message: '' }]);
    expect(window.latestPipelineStatus).toEqual({ status: 'running', phase: 'matching', message: '' });
    // Only the next poll: the settled request left no timeout behind.
    expect(jest.getTimerCount()).toBe(1);

    jest.advanceTimersByTime(1499);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('an error response keeps the last status and polls again at the idle interval', async () => {
    window.initialPipelineStatus = { status: 'idle', phase: 'idle', message: '' };
    const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(() =>
      jsonResponse({ error: 'Service unavailable' }, 503),
    );
    window.fetch = fetchMock;
    handle = initPipelineStatus();

    await settle();
    expect(updates).toEqual([{ status: 'idle', phase: 'idle', message: '' }]);
    expect(window.latestPipelineStatus).toEqual({ status: 'idle', phase: 'idle', message: '' });
    expect(jest.getTimerCount()).toBe(1);

    jest.advanceTimersByTime(9999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('a request without an answer is aborted after five seconds and polling continues', async () => {
    const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    window.fetch = fetchMock;
    handle = initPipelineStatus();

    const signal = fetchMock.mock.calls[0]?.[1]?.signal;
    expect(signal).toBeDefined();

    jest.advanceTimersByTime(4999);
    expect(signal?.aborted).toBe(false);
    jest.advanceTimersByTime(1);
    expect(signal?.aborted).toBe(true);

    await settle();
    expect(updates).toEqual([]);
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(10000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('keeps navbar tooltip instances alive across unchanged polls and updates or disposes on change', async () => {
    document.body.innerHTML = `
      <span id="navbarDataUpdated" data-default-label="Data updated: 2026-12-17 23:22" data-running-label="Pipeline running in the background">
        <button type="button" id="navbarDataWarning" title="Stale data warning"></button>
        <button type="button" id="navbarNextRunInfo" title="Next update starts: soon"></button>
        <span id="navbarDataUpdatedText"></span>
      </span>
    `;

    interface MockTooltipInstance {
      dispose: jest.Mock;
      setContent: jest.Mock;
    }

    const instances = new Map<Element, MockTooltipInstance>();
    const getInstance = jest.fn((element: Element) => instances.get(element) ?? null);
    const getOrCreateInstance = jest.fn((element: Element) => {
      let instance = instances.get(element);
      if (!instance) {
        instance = {
          dispose: jest.fn(() => {
            instances.delete(element);
          }),
          setContent: jest.fn(),
        };
        instances.set(element, instance);
      }
      return instance;
    });

    window.bootstrap = {
      Tooltip: {
        getInstance,
        getOrCreateInstance,
      },
    };

    const responses: PipelineStatusResponse[] = [
      {
        status: 'running',
        phase: 'matching',
        message: '',
        data_warning: 'Stale data warning',
        next_run_at: '2026-12-20T03:00:00+01:00',
      },
      {
        status: 'running',
        phase: 'matching',
        message: '',
        data_warning: 'Stale data warning',
        next_run_at: '2026-12-20T03:00:00+01:00',
      },
      {
        status: 'running',
        phase: 'matching',
        message: '',
        data_warning: 'Updated data warning',
        next_run_at: '2026-12-20T03:00:00+01:00',
      },
      {
        status: 'idle',
        phase: 'idle',
        message: '',
        data_warning: null,
        next_run_at: '2026-12-20T03:00:00+01:00',
      },
    ];

    let callIndex = 0;
    window.fetch = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(() => {
      const payload = responses[Math.min(callIndex, responses.length - 1)];
      callIndex += 1;
      return jsonResponse(payload);
    });

    const warningEl = document.getElementById('navbarDataWarning') as HTMLElement;
    const nextRunEl = document.getElementById('navbarNextRunInfo') as HTMLElement;

    handle = initPipelineStatus();
    await settle();

    // First poll initializes each tooltip once and clears native title so it does not double up.
    const warningTooltip = instances.get(warningEl);
    const nextRunTooltip = instances.get(nextRunEl);
    expect(warningTooltip).toBeDefined();
    expect(nextRunTooltip).toBeDefined();
    expect(getOrCreateInstance).toHaveBeenCalledTimes(2);
    expect(warningEl.hidden).toBe(false);
    expect(warningEl.getAttribute('data-bs-title')).toBe('Stale data warning');
    expect(warningEl.getAttribute('title')).toBeNull();

    // Second poll with identical warning & next_run_at does not dispose or recreate tooltips.
    jest.advanceTimersByTime(1500);
    await settle();
    expect(warningTooltip?.dispose).not.toHaveBeenCalled();
    expect(warningTooltip?.setContent).not.toHaveBeenCalled();
    expect(nextRunTooltip?.dispose).not.toHaveBeenCalled();
    expect(nextRunTooltip?.setContent).not.toHaveBeenCalled();
    expect(getOrCreateInstance).toHaveBeenCalledTimes(2);

    // Third poll with changed warning updates content in place without disposing.
    jest.advanceTimersByTime(1500);
    await settle();
    expect(warningTooltip?.dispose).not.toHaveBeenCalled();
    expect(warningTooltip?.setContent).toHaveBeenCalledWith({
      '.tooltip-inner': 'Updated data warning',
    });
    expect(warningEl.getAttribute('data-bs-title')).toBe('Updated data warning');
    expect(warningEl.getAttribute('title')).toBeNull();
    expect(nextRunTooltip?.dispose).not.toHaveBeenCalled();

    // Fourth poll clearing the warning disposes only the warning tooltip and hides the button.
    jest.advanceTimersByTime(1500);
    await settle();
    expect(warningTooltip?.dispose).toHaveBeenCalledTimes(1);
    expect(warningEl.hidden).toBe(true);
    expect(warningEl.getAttribute('data-bs-title')).toBeNull();
    expect(nextRunTooltip?.dispose).not.toHaveBeenCalled();
  });
});
