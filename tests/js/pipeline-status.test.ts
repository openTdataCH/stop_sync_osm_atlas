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
});
