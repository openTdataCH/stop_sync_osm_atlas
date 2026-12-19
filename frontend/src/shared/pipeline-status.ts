/**
 * Navbar pipeline-status poller.
 *
 * Syncs data freshness timestamp, next-run tooltip, warning badge, and dispatches
 * `pipeline-status:update` CustomEvents consumed by the Data Analytics view.
 */
import type { PipelineStatusResponse } from '../../types/api';
import { fetchApi } from './api';
import { toDate } from './date';
import { byId } from './dom';

const POLL_MS_IDLE = 10_000;
const POLL_MS_ACTIVE = 1_500;
const REQUEST_TIMEOUT_MS = 5_000;

export interface PipelineStatusHandle {
  destroy(): void;
}

function isPipelineRunning(status: PipelineStatusResponse | null): boolean {
  return status?.status === 'running';
}

function formatNextRunTime(value: Date | null): string {
  if (!value) return '';
  return value.toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatLabelTimestamp(value: string | null | undefined): string {
  if (!value || value.length < 16) return '';
  return `${value.slice(0, 10)} ${value.slice(11, 16)}`;
}

function syncBootstrapTooltip(element: HTMLElement | null, tooltipText: string): void {
  const tooltipApi = window.bootstrap?.Tooltip;
  if (!tooltipApi || !element) return;

  const existing = tooltipApi.getInstance(element);
  if (!tooltipText) {
    existing?.dispose();
    return;
  }

  if (existing) {
    if (typeof existing.setContent === 'function') {
      existing.setContent({ '.tooltip-inner': tooltipText });
      return;
    }
    existing.dispose();
  }

  tooltipApi.getOrCreateInstance(element, {
    trigger: 'hover focus',
    placement: 'bottom',
  });
}

function setTooltipButton(element: HTMLElement, tooltipText: string): void {
  if (!tooltipText) {
    element.hidden = true;
    element.removeAttribute('title');
    element.removeAttribute('data-bs-original-title');
    element.removeAttribute('data-bs-title');
    syncBootstrapTooltip(element, '');
    return;
  }

  const tooltipApi = window.bootstrap?.Tooltip;
  const existing = tooltipApi?.getInstance(element) ?? null;
  const currentText = element.getAttribute('data-bs-title');

  element.hidden = false;

  if (currentText === tooltipText && (!tooltipApi || existing)) {
    return;
  }

  element.setAttribute('data-bs-title', tooltipText);
  if (tooltipApi) {
    element.removeAttribute('title');
    element.removeAttribute('data-bs-original-title');
  } else {
    element.setAttribute('title', tooltipText);
  }
  syncBootstrapTooltip(element, tooltipText);
}

export function initPipelineStatus(): PipelineStatusHandle {
  let timerHandle: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;
  let activeTimeout: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;

  const initial = window.initialPipelineStatus;
  let latestStatus: PipelineStatusResponse | null =
    initial && Object.keys(initial).length > 0 ? (initial as PipelineStatusResponse) : null;

  const getNextRunAtValue = (element: HTMLElement | null): string | null => {
    if (!element) return null;
    if (latestStatus?.next_run_at) return latestStatus.next_run_at;
    return element.getAttribute('data-pipeline-next-run-at');
  };

  const buildNextRunTooltipText = (element: HTMLElement | null): string => {
    const nextRunAt = toDate(getNextRunAtValue(element));
    return nextRunAt ? `Next update starts: ${formatNextRunTime(nextRunAt)}` : '';
  };

  const syncNextRunInfo = (): void => {
    const dataUpdatedEl = byId('navbarDataUpdated');
    const infoEl = byId('navbarNextRunInfo');
    if (!dataUpdatedEl || !infoEl) return;
    setTooltipButton(infoEl, buildNextRunTooltipText(dataUpdatedEl));
  };

  const syncDataWarning = (): void => {
    const el = byId('navbarDataWarning');
    if (!el) return;
    const warning = latestStatus?.data_warning || '';
    setTooltipButton(el, warning);
    if (warning) {
      el.setAttribute('aria-label', warning);
    } else {
      el.removeAttribute('aria-label');
    }
  };

  const syncNavbarStatusLabel = (): void => {
    const el = byId('navbarDataUpdated');
    const textEl = byId('navbarDataUpdatedText');
    if (!el || !textEl) return;
    if (isPipelineRunning(latestStatus)) {
      textEl.textContent = el.getAttribute('data-running-label') || 'Pipeline running in the background';
      return;
    }
    textEl.textContent = el.getAttribute('data-default-label') || textEl.textContent;
  };

  const syncNavbarDataUpdatedValue = (): void => {
    const el = byId('navbarDataUpdated');
    const endedAt = latestStatus?.last_pipeline_data_import_ended_at;
    if (!el || !endedAt) return;
    const formatted = formatLabelTimestamp(endedAt);
    if (!formatted) return;
    el.setAttribute('data-data-updated-at', endedAt);
    el.setAttribute('data-default-label', `Data updated: ${formatted}`);
  };

  const applyStatus = (status: PipelineStatusResponse | null | undefined): void => {
    latestStatus = status ?? ({} as PipelineStatusResponse);
    window.latestPipelineStatus = latestStatus;

    const dataUpdatedEl = byId('navbarDataUpdated');
    if (dataUpdatedEl) {
      if (Object.hasOwn(latestStatus, 'next_run_at')) {
        dataUpdatedEl.setAttribute('data-pipeline-next-run-at', latestStatus.next_run_at || '');
      }
      syncNavbarDataUpdatedValue();
    }
    syncNavbarStatusLabel();
    syncNextRunInfo();
    syncDataWarning();

    document.dispatchEvent(new CustomEvent('pipeline-status:update', { detail: latestStatus }));
  };

  const scheduleNextTick = (): void => {
    if (destroyed) return;
    if (timerHandle) clearTimeout(timerHandle);
    timerHandle = setTimeout(fetchStatus, isPipelineRunning(latestStatus) ? POLL_MS_ACTIVE : POLL_MS_IDLE);
  };

  const fetchStatus = (): void => {
    if (destroyed) return;
    const controller = new AbortController();
    activeController = controller;
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    activeTimeout = timeout;

    fetchApi('/api/system/pipeline_status', null, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(
        (data) => {
          if (!destroyed) applyStatus(data);
        },
        () => {
          // A failed, timed-out or malformed answer keeps the last status until the next poll.
        },
      )
      .finally(() => {
        clearTimeout(timeout);
        if (activeTimeout === timeout) activeTimeout = null;
        if (activeController === controller) activeController = null;
        scheduleNextTick();
      });
  };

  if (latestStatus) {
    applyStatus(latestStatus);
  } else {
    syncNavbarStatusLabel();
    syncNextRunInfo();
  }
  fetchStatus();

  return {
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      if (timerHandle) {
        clearTimeout(timerHandle);
        timerHandle = null;
      }
      if (activeTimeout) {
        clearTimeout(activeTimeout);
        activeTimeout = null;
      }
      if (activeController) {
        activeController.abort();
        activeController = null;
      }
    },
  };
}
