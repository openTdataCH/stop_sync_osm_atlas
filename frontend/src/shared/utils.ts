/**
 * Shared utility functions used across the application.
 */
import type { ReviewConfig } from '../../types/vendor';
import { formatDuration } from './date';
import { element } from './dom';

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(text: unknown): string {
  return (text == null ? '' : String(text)).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

export function getReviewConfig(): ReviewConfig {
  return window.ReviewConfig ?? {};
}

// Presentation labels stay separate from the app's compatibility field names.
export function sourceLabel(): string {
  return String(getReviewConfig().source_label || 'ATLAS');
}

export function sourceIdLabel(): string {
  return String(getReviewConfig().source_id_label || 'SLOID');
}

// The timetable side of a route comparison: routes and variants come from GTFS, not from the stop registry.
export function routeSourceLabel(): string {
  return String(getReviewConfig().route_source_label || 'GTFS');
}

export function sourceLabelHtml(): string {
  return escapeHtml(sourceLabel());
}

export function sourceIdLabelHtml(): string {
  return escapeHtml(sourceIdLabel());
}

// 49452 -> "49,452": counts shown to people, grouped by thousands.
export function formatCount(value: number | string | null | undefined): string {
  return Number(value || 0).toLocaleString('en-US');
}

export function hasCapability(name: string): boolean {
  return getReviewConfig().capabilities?.[name] !== false;
}

export interface SourceUrlInput {
  id?: string | number | null;
  sloid?: string | null;
  uic_ref?: string | null;
}

export function sourceUrl(data: SourceUrlInput): string | null {
  const template = getReviewConfig().source_url_template;
  if (!template) return null;
  let complete = true;
  const url = template.replace(/\{(id|sloid|uic_ref)\}/g, (_, key: 'id' | 'sloid' | 'uic_ref') => {
    const value = key === 'id' ? (data.sloid ?? data.id) : data[key];
    if (value == null || value === '') complete = false;
    return encodeURIComponent(value == null ? '' : String(value));
  });
  return complete && /^https?:\/\//i.test(url) ? url : null;
}

export type MessageType = 'success' | 'error' | 'warning' | 'info';

/**
 * Display a temporary toast notification (accepts trusted/already-escaped HTML).
 */
export function showTemporaryMessage(
  message: string,
  type: MessageType = 'info',
  duration = 3000,
): void {
  const alertClass =
    type === 'success'
      ? 'alert-success'
      : type === 'error'
        ? 'alert-danger'
        : type === 'warning'
          ? 'alert-warning'
          : 'alert-info';

  const icon =
    type === 'success'
      ? 'fas fa-check-circle'
      : type === 'error'
        ? 'fas fa-exclamation-circle'
        : type === 'warning'
          ? 'fas fa-exclamation-triangle'
          : 'fas fa-info-circle';

  const messageContainer = document.createElement('div');
  messageContainer.className = `temporary-message alert ${alertClass}`;
  messageContainer.innerHTML = `<i class="${icon}"></i> ${message}`;

  document.body.appendChild(messageContainer);

  requestAnimationFrame(() => {
    messageContainer.classList.add('show');
  });

  setTimeout(() => {
    let removed = false;
    const remove = (): void => {
      if (removed) return;
      removed = true;
      if (messageContainer.parentNode) {
        messageContainer.parentNode.removeChild(messageContainer);
      }
    };

    messageContainer.style.animation = 'toastSlideOut var(--transition-slow) ease-in forwards';
    messageContainer.addEventListener('animationend', remove, { once: true });
    setTimeout(remove, 500);
  }, duration);
}

/**
 * Show a plain-text toast without blocking the page (never uses alert()).
 */
export function notify(text: string, type: MessageType = 'warning'): void {
  showTemporaryMessage(escapeHtml(text), type, 4000);
}

export type QueryParamPrimitive = string | number | boolean | null | undefined;
export type QueryParams = Record<string, QueryParamPrimitive | readonly QueryParamPrimitive[]>;

export interface FetchJsonOptions {
  signal?: AbortSignal | null;
  method?: string;
  headers?: Record<string, string>;
  cache?: RequestCache;
  body?: unknown;
}

export class HttpError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
  }
}

function extractServerMessage(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  if (typeof record.error === 'string' && record.error) return record.error;
  if (typeof record.message === 'string' && record.message) return record.message;
  return null;
}

/**
 * Request JSON from `url`, serializing non-empty query parameters and throwing HttpError on non-2xx.
 */
export async function fetchJson<T = unknown>(
  url: string,
  params?: QueryParams | URLSearchParams | null,
  options: FetchJsonOptions = {},
): Promise<T> {
  let queryString = '';
  if (params instanceof URLSearchParams) {
    queryString = params.toString();
  } else if (params) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || value === '') continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item !== undefined && item !== null && item !== '') {
            query.append(key, String(item));
          }
        }
      } else {
        query.append(key, String(value));
      }
    }
    queryString = query.toString();
  }

  const requestUrl = queryString
    ? `${url}${url.includes('?') ? '&' : '?'}${queryString}`
    : url;

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers,
  };
  const init: RequestInit = {
    method: options.method || 'GET',
    headers,
  };
  if (options.signal) init.signal = options.signal;
  if (options.cache) init.cache = options.cache;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }

  const response = await window.fetch(requestUrl, init);
  if (response.ok) {
    return (await response.json()) as T;
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  const serverMessage = extractServerMessage(body);
  throw new HttpError(
    serverMessage || `Request failed with status ${response.status}`,
    response.status,
    body,
  );
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

// A request that failed because it was cancelled, by its error or by its controller.
export function isAbort(error: unknown, controller: AbortController | null | undefined): boolean {
  return isAbortError(error) || Boolean(controller?.signal?.aborted);
}

// For the factories that take callbacks in their options, such as MapViewportLoader.
export function assertFunction(value: unknown, owner: string, name: string): void {
  if (typeof value !== 'function') {
    throw new Error(`${owner} requires options.${name} to be a function.`);
  }
}

export function buildErrorMessage(error: unknown, fallbackMessage: string): string {
  if (error instanceof HttpError) {
    return extractServerMessage(error.body) || fallbackMessage;
  }
  if (error && typeof error === 'object' && 'body' in error) {
    const msg = extractServerMessage((error as { body?: unknown }).body);
    if (msg) return msg;
  }
  return fallbackMessage;
}

export function isMobileViewport(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 768px)').matches;
}

export function isScrolledToBottom(): boolean {
  const candidates = [document.scrollingElement, document.body];
  return candidates.some(
    (el) => Boolean(el) && el!.scrollTop > 0 && el!.scrollHeight - el!.scrollTop - el!.clientHeight < 2,
  );
}

export { element, formatDuration };
