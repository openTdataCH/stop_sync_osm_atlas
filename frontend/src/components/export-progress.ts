/**
 * The export progress overlay (templates/components/export_overlay.html), used
 * by the Data page's exports and the documentation PDF. A task is started with
 * a POST, polled at `/api/exports/<id>/progress` until it is complete, and its
 * file is then downloaded from `/api/exports/<id>/download`.
 */
import type { ExportProgressResponse, ExportStartResponse } from '../../types/api';
import { cancelExportTask, fetchExportProgress } from '../shared/api';
import { byId, setShown, setText } from '../shared/dom';
import {
  buildErrorMessage,
  fetchJson,
  formatCount,
  HttpError,
  isAbortError,
} from '../shared/utils';

// Keep polling comfortably under the 240/min export progress limiter.
const PROGRESS_POLL_INTERVAL_MS = 1_500;
const TARGET_PROGRESS_DURATION_MS = 20_000;
const MAX_ACTIVE_PROGRESS_PERCENT = 95;
const PROGRESS_ANIMATION_INTERVAL_MS = 120;
const START_TIMEOUT_MS = 10_000;
const POLL_TIMEOUT_MS = 8_000;
const CANCEL_TIMEOUT_MS = 5_000;
const DOWNLOAD_DELAY_MS = 500;
const HIDE_AFTER_DOWNLOAD_MS = 500;
const REVOKE_URL_DELAY_MS = 1_000;

export interface StartExportOptions {
  generateUrl: string;
  params?: Record<string, unknown>;
  showCounters?: boolean;
}

interface ActiveExportTask {
  id: string | null;
  showCounters: boolean;
}

let currentTask: ActiveExportTask | null = null;
let status: ExportProgressResponse['status'] = 'starting';
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let animationTimer: ReturnType<typeof setInterval> | null = null;
let downloadDelayTimer: ReturnType<typeof setTimeout> | null = null;
let hideOverlayTimer: ReturnType<typeof setTimeout> | null = null;
let animationStartedAt: number | null = null;
let progressValue = 0;

const activeControllers = new Set<AbortController>();

function taskDownloadUrl(id: string): string {
  return `/api/exports/${encodeURIComponent(id)}/download`;
}

function getErrorStatus(error: unknown): number | null {
  if (error instanceof HttpError) return error.status;
  if (error && typeof error === 'object' && 'status' in error) {
    const candidate = (error as { status?: unknown }).status;
    return typeof candidate === 'number' ? candidate : null;
  }
  return null;
}

function setCancelButtonLabel(label: 'Cancel' | 'Close'): void {
  const btn = byId('cancelReportBtn');
  if (!btn) return;
  btn.innerHTML = `<i class="fas fa-times me-1" aria-hidden="true"></i>${label}`;
}

function setBarStriped(striped: boolean): void {
  const bar = byId('reportProgressBar');
  if (!bar) return;
  bar.classList.toggle('progress-bar-striped', striped);
  bar.classList.toggle('progress-bar-animated', striped);
}

function setProgressBarValue(value: number): void {
  progressValue = Math.max(0, Math.min(100, Math.round(value || 0)));
  const bar = byId('reportProgressBar');
  if (!bar) return;
  bar.style.width = `${progressValue}%`;
  bar.setAttribute('aria-valuenow', String(progressValue));
}

function abortActiveRequests(): void {
  for (const controller of activeControllers) {
    controller.abort();
  }
  activeControllers.clear();
}

function runWithTimeout<T>(
  ms: number,
  executor: (signal: AbortSignal, isTimedOut: () => boolean) => Promise<T>,
  trackForCancel = true,
): Promise<T> {
  const controller = new AbortController();
  if (trackForCancel) {
    activeControllers.add(controller);
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);

  return executor(controller.signal, () => timedOut).finally(() => {
    clearTimeout(timer);
    activeControllers.delete(controller);
  });
}

// The bar eases towards 95 % over about 20 s while the server works, as
// the progress the server reports is too coarse to show.
function timedProgressPercent(): number {
  if (!animationStartedAt) return 0;
  const elapsed = Math.min((Date.now() - animationStartedAt) / TARGET_PROGRESS_DURATION_MS, 1);
  return MAX_ACTIVE_PROGRESS_PERCENT * (1 - Math.pow(1 - elapsed, 3));
}

function activeProgressText(percent: number): string {
  if (status === 'starting' && percent < 10) return 'Starting...';
  return `Generating file... ${percent}%`;
}

function renderTimedProgress(): void {
  if (status === 'completed' || status === 'error' || status === 'cancelled') return;
  setProgressBarValue(Math.max(progressValue, timedProgressPercent()));
  setText(byId('progressText'), activeProgressText(progressValue));
}

function stopProgressAnimation(): void {
  if (animationTimer !== null) {
    clearInterval(animationTimer);
    animationTimer = null;
  }
}

function startProgressAnimation(): void {
  if (!animationStartedAt) animationStartedAt = Date.now();
  stopProgressAnimation();
  setBarStriped(true);
  animationTimer = setInterval(renderTimedProgress, PROGRESS_ANIMATION_INTERVAL_MS);
  renderTimedProgress();
}

function stopProgressPolling(): void {
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function clearDownloadTimers(): void {
  if (downloadDelayTimer !== null) {
    clearTimeout(downloadDelayTimer);
    downloadDelayTimer = null;
  }
  if (hideOverlayTimer !== null) {
    clearTimeout(hideOverlayTimer);
    hideOverlayTimer = null;
  }
}

function updateProgressCounters(processed: number, total: number): void {
  setText(byId('entriesProcessed'), formatCount(processed));
  setText(byId('totalEntries'), formatCount(total));
  setShown(byId('progressCounters'), Boolean(currentTask?.showCounters && total > 0));
}

function hideOverlay(): void {
  setShown(byId('reportLoadingOverlay'), false);
}

function showError(message: string): void {
  const safeMessage =
    typeof message === 'string' && message
      ? message
      : 'An error occurred during report generation.';
  stopProgressAnimation();
  stopProgressPolling();
  clearDownloadTimers();
  setCancelButtonLabel('Close');
  setShown(byId('progressControls'), true);
  setText(byId('errorMessage'), safeMessage);
  setShown(byId('errorSection'), true);
}

/** Resets the overlay and shows it with the given title. */
export function openExportOverlay(title?: string): void {
  abortActiveRequests();
  stopProgressAnimation();
  stopProgressPolling();
  clearDownloadTimers();
  animationStartedAt = null;
  status = 'starting';
  currentTask = null;

  setText(byId('overlayTitle'), title || 'Generating Report');
  setProgressBarValue(0);
  setBarStriped(false);
  setCancelButtonLabel('Cancel');
  setText(byId('progressText'), 'Starting...');
  setText(byId('entriesProcessed'), '0');
  setText(byId('totalEntries'), '0');
  setShown(byId('progressCounters'), false);
  setShown(byId('downloadSection'), false);
  setShown(byId('errorSection'), false);
  setShown(byId('progressControls'), true);
  setShown(byId('reportLoadingOverlay'), true);
}

function downloadFilename(response: Response): string | null {
  const disposition = response.headers.get('content-disposition') || '';
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      // Malformed percent-encoding; fall back to ASCII filename if present.
    }
  }
  const asciiMatch = disposition.match(/filename="?([^";]+)"?/i);
  return asciiMatch?.[1] ?? null;
}

function triggerBrowserDownload(blob: Blob, filename: string | null): void {
  const objectUrl = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename || 'download';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => {
    window.URL.revokeObjectURL(objectUrl);
  }, REVOKE_URL_DELAY_MS);
}

function parseDownloadError(response: Response, bodyText: string): string {
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      const payload = JSON.parse(bodyText) as { error?: unknown; message?: unknown } | null;
      if (payload && typeof payload.error === 'string' && payload.error) return payload.error;
      if (payload && typeof payload.message === 'string' && payload.message) return payload.message;
    } catch {
      // Fall back to plain text handling below.
    }
  }
  if (bodyText) return bodyText;
  return response.status ? `Download failed (${response.status}).` : 'Download failed.';
}

function downloadCompletedTask(finishedTask: ActiveExportTask, downloadUrl: string): void {
  if (currentTask !== finishedTask) return;
  setText(byId('progressText'), 'Preparing download...');

  const controller = new AbortController();
  activeControllers.add(controller);

  window
    .fetch(downloadUrl, {
      method: 'GET',
      credentials: 'same-origin',
      signal: controller.signal,
    })
    .then(async (response) => {
      if (!response.ok) {
        const bodyText = await response.text();
        throw new Error(parseDownloadError(response, bodyText));
      }
      const filename = downloadFilename(response);
      const blob = await response.blob();
      return { blob, filename };
    })
    .then((result) => {
      if (currentTask !== finishedTask) return;
      triggerBrowserDownload(result.blob, result.filename);
      clearDownloadTimers();
      hideOverlayTimer = setTimeout(() => {
        hideOverlayTimer = null;
        if (currentTask !== finishedTask) return;
        hideOverlay();
      }, HIDE_AFTER_DOWNLOAD_MS);
    })
    .catch((error: unknown) => {
      if (currentTask !== finishedTask || isAbortError(error)) return;
      const message = error instanceof Error && error.message ? error.message : 'Download failed.';
      showError(message);
    })
    .finally(() => {
      activeControllers.delete(controller);
    });
}

function showDownloadSection(finishedTask: ActiveExportTask | null): void {
  setShown(byId('progressControls'), false);
  setShown(byId('downloadSection'), true);
  if (!finishedTask?.id) return;

  clearDownloadTimers();
  downloadDelayTimer = setTimeout(() => {
    downloadDelayTimer = null;
    if (currentTask !== finishedTask || !finishedTask.id) return;
    downloadCompletedTask(finishedTask, taskDownloadUrl(finishedTask.id));
  }, DOWNLOAD_DELAY_MS);
}

export function updateExportProgress(progress: ExportProgressResponse | null | undefined): void {
  if (!progress) return;
  status = progress.status || 'processing';
  updateProgressCounters(progress.processed ?? 0, progress.total ?? 0);

  if (status === 'starting') {
    setText(byId('progressText'), 'Starting...');
    if (animationTimer === null) startProgressAnimation();
  } else if (status === 'processing' || status === 'finalizing') {
    if (animationTimer === null) startProgressAnimation();
    renderTimedProgress();
  } else if (status === 'completed') {
    stopProgressAnimation();
    setText(byId('progressText'), 'Complete!');
    setProgressBarValue(100);
    setBarStriped(false);
    stopProgressPolling();
    showDownloadSection(currentTask);
  } else if (status === 'error') {
    stopProgressAnimation();
    stopProgressPolling();
    showError(progress.error || 'Unknown error occurred');
  } else if (status === 'cancelled') {
    stopProgressAnimation();
    stopProgressPolling();
    clearDownloadTimers();
    hideOverlay();
  }
}

function scheduleNextPoll(polled: ActiveExportTask): void {
  stopProgressPolling();
  if (currentTask !== polled || !polled.id) return;

  pollTimer = setTimeout(() => {
    pollTimer = null;
    void pollOnce(polled);
  }, PROGRESS_POLL_INTERVAL_MS);
}

async function pollOnce(polled: ActiveExportTask): Promise<void> {
  if (currentTask !== polled || !polled.id) return;
  const taskId = polled.id;

  let timedOut = false;
  try {
    const progress = await runWithTimeout(POLL_TIMEOUT_MS, (signal, isTimedOut) =>
      fetchExportProgress(taskId, { signal }).catch((err: unknown) => {
        timedOut = isTimedOut();
        throw err;
      }),
    );

    if (currentTask !== polled) return;
    updateExportProgress(progress);

    if (
      currentTask === polled &&
      status !== 'completed' &&
      status !== 'error' &&
      status !== 'cancelled'
    ) {
      scheduleNextPoll(polled);
    }
  } catch (error: unknown) {
    if (currentTask !== polled) return;
    if (isAbortError(error) && !timedOut) return;

    const httpStatus = getErrorStatus(error);
    if (httpStatus !== null && httpStatus !== 429 && httpStatus >= 400) {
      showError(buildErrorMessage(error, `Progress check failed (${httpStatus}).`));
      return;
    }

    scheduleNextPoll(polled);
  }
}

/**
 * Starts an asynchronous export task.
 */
export function startExport(options: Partial<StartExportOptions> = {}): void {
  if (!options.generateUrl) {
    showError('Task endpoint is not configured.');
    return;
  }

  abortActiveRequests();
  stopProgressPolling();
  clearDownloadTimers();

  const startedTask: ActiveExportTask = {
    id: null,
    showCounters: Boolean(options.showCounters),
  };
  currentTask = startedTask;

  const params =
    options.params && typeof options.params === 'object' && !Array.isArray(options.params)
      ? options.params
      : {};

  runWithTimeout(START_TIMEOUT_MS, (signal) =>
    fetchJson<ExportStartResponse>(options.generateUrl!, null, {
      method: 'POST',
      body: params,
      signal,
    }),
  ).then(
    (response) => {
      if (currentTask !== startedTask) return;
      if (response?.task_id) {
        startedTask.id = response.task_id;
        status = 'starting';
        startProgressAnimation();
        scheduleNextPoll(startedTask);
      } else {
        showError('Failed to start task');
      }
    },
    (error: unknown) => {
      if (currentTask !== startedTask || isAbortError(error)) return;
      const httpStatus = getErrorStatus(error);
      const message =
        httpStatus === 429
          ? 'Rate limit exceeded. Please wait a while before requesting another report.'
          : buildErrorMessage(error, 'Unknown error');
      showError(`Error starting task: ${message}`);
    },
  );
}

/** Stops the task on the server, cancels all pending timers/requests, and hides the overlay. */
export function cancelExport(): void {
  const cancelled = currentTask;
  currentTask = null;

  abortActiveRequests();
  stopProgressPolling();
  stopProgressAnimation();
  clearDownloadTimers();

  if (cancelled?.id) {
    const taskId = cancelled.id;
    runWithTimeout(CANCEL_TIMEOUT_MS, (signal) => cancelExportTask(taskId, { signal }), false).catch(
      () => {
        // The overlay is closed either way.
      },
    );
  }

  hideOverlay();
}

if (typeof document !== 'undefined') {
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('#cancelReportBtn')) {
      cancelExport();
    }
  });
}

export const ExportProgress = Object.freeze({
  open: openExportOverlay,
  start: startExport,
  cancel: cancelExport,
  updateProgress: updateExportProgress,
});
