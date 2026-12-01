/**
 * Shareable page URLs.
 *
 * Pages keep what they show in the address bar, so the address bar is always
 * a permalink. Everything is written with history.replaceState, which fires no
 * map or hashchange events.
 *
 * Map views follow openstreetmap.org: #map=<zoom>/<lat>/<lon>.
 */
import type L from 'leaflet';
import { AppConstants } from './constants';
import { toPublicOsmParam } from './osm';
import { escapeHtml, showTemporaryMessage } from './utils';

export const HASH_DEBOUNCE_MS = 300;
export const COPIED_FEEDBACK_MS = 1500;
const DEFAULT_SAFE = ',:/';

export interface MapLimits {
  minZoom?: number;
  maxZoom?: number;
  maxBounds?: [[number, number], [number, number]] | null;
}

export interface MapView {
  center: [number, number];
  zoom: number;
}

export interface DestroyableHandle {
  destroy(): void;
}

export interface SelectionTracker<T = unknown> {
  open(item: T, query: string | null | undefined): boolean;
  close(item: T): boolean;
  clear(): void;
}

interface CopyFeedbackState {
  button: HTMLElement;
  html: string;
  timer: ReturnType<typeof setTimeout>;
}

let copyFeedback: CopyFeedbackState | null = null;

function mapLimits(overrides?: MapLimits): Required<MapLimits> {
  return {
    minZoom: overrides?.minZoom ?? AppConstants.MAP.MIN_ZOOM,
    maxZoom: overrides?.maxZoom ?? AppConstants.MAP.MAX_ZOOM,
    maxBounds: overrides?.maxBounds !== undefined ? overrides.maxBounds : AppConstants.MAP.MAX_BOUNDS,
  };
}

function isInsideBounds(
  lat: number,
  lon: number,
  bounds: [[number, number], [number, number]] | null,
): boolean {
  if (!bounds) return Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  const south = Math.min(bounds[0][0], bounds[1][0]);
  const north = Math.max(bounds[0][0], bounds[1][0]);
  const west = Math.min(bounds[0][1], bounds[1][1]);
  const east = Math.max(bounds[0][1], bounds[1][1]);
  return lat >= south && lat <= north && lon >= west && lon <= east;
}

/**
 * Parse a comma-separated query parameter (supporting repeated keys too) into a deduplicated string array.
 */
export function parseCsvParam(params: URLSearchParams, key: string): string[] {
  const seen = new Set<string>();
  const values: string[] = [];
  for (const raw of params.getAll(key)) {
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        values.push(trimmed);
      }
    }
  }
  return values;
}

export function parseMapHash(hash: string | null | undefined, limits?: MapLimits): MapView | null {
  const resolved = mapLimits(limits);
  let match: RegExpExecArray | null = null;
  String(hash || '')
    .replace(/^#/, '')
    .split('&')
    .some((part) => {
      match = /^map=(\d{1,2})\/(-?\d{1,3}(?:\.\d+)?)\/(-?\d{1,3}(?:\.\d+)?)$/.exec(part);
      return Boolean(match);
    });
  if (!match) return null;

  const zoom = Number(match[1]);
  const lat = Number(match[2]);
  const lon = Number(match[3]);
  if (zoom < resolved.minZoom || zoom > resolved.maxZoom) return null;
  if (!isInsideBounds(lat, lon, resolved.maxBounds)) return null;
  return { center: [lat, lon], zoom };
}

export function formatMapHash(zoom: number, lat: number, lon: number): string {
  const round = (value: number): string => String(Number(Number(value).toFixed(5)));
  return `#map=${Math.round(zoom)}/${round(lat)}/${round(lon)}`;
}

export function currentMapHash(map: Pick<L.Map, 'getCenter' | 'getZoom'>): string {
  let center = map.getCenter();
  if (typeof center.wrap === 'function') center = center.wrap();
  return formatMapHash(map.getZoom(), center.lat, center.lng);
}

export function initialMapView(defaultView: MapView, limits?: MapLimits): MapView {
  return parseMapHash(window.location.hash, limits) || defaultView;
}

function encodeValue(value: string | number | boolean, safe: string): string {
  return encodeURIComponent(String(value))
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, '+')
    .replace(/%([0-9A-F]{2})/g, (escaped, hex: string) => {
      const character = String.fromCharCode(parseInt(hex, 16));
      return safe.includes(character) ? character : escaped;
    });
}

export function encodeParams(
  params: Record<string, string | number | boolean | null | undefined> | null | undefined,
  safe: string = DEFAULT_SAFE,
): string {
  if (!params) return '';
  return Object.keys(params)
    .filter((key) => {
      const value = params[key];
      return value !== null && value !== undefined && value !== '';
    })
    .map((key) => `${encodeValue(key, safe)}=${encodeValue(params[key]!, safe)}`)
    .join('&');
}

function decodeQueryKey(part: string): string {
  const key = (part.split('=')[0] ?? '').replace(/\+/g, ' ');
  try {
    return decodeURIComponent(key);
  } catch {
    return key;
  }
}

export function buildSearch(
  search: string | null | undefined,
  removeKeys: readonly string[] | null | undefined,
  appendQuery?: string,
): string {
  const drop = removeKeys ?? [];
  const parts = String(search || '')
    .replace(/^\?/, '')
    .split('&')
    .filter((part) => Boolean(part) && !drop.includes(decodeQueryKey(part)));
  if (appendQuery) parts.push(appendQuery);
  return parts.length ? `?${parts.join('&')}` : '';
}

export function replaceUrl(changes: { search?: string; hash?: string }): boolean {
  const current = window.location;
  const search = changes.search !== undefined ? changes.search : current.search;
  const hash = changes.hash !== undefined ? changes.hash : current.hash;
  if (search === current.search && hash === current.hash) return false;
  window.history.replaceState(window.history.state, '', `${current.pathname}${search}${hash}`);
  return true;
}

export function pageUrl(search?: string, hash?: string): string {
  const current = window.location;
  return `${current.origin}${current.pathname}${search || ''}${hash || ''}`;
}

export function stopParams(
  type: 'atlas' | 'osm' | string,
  ref: string | number | null | undefined,
): { sloid: string } | { osm: string } | null {
  if (!ref) return null;
  if (type === 'atlas') return { sloid: String(ref) };
  if (type !== 'osm') return null;
  const osmParam = toPublicOsmParam(ref);
  return osmParam ? { osm: osmParam } : null;
}

export function bindMapHash(
  map: Pick<L.Map, 'getCenter' | 'getZoom' | 'setView' | 'on' | 'off'>,
  limits?: MapLimits,
): DestroyableHandle {
  let timer: ReturnType<typeof setTimeout> | null = null;

  const write = (): void => {
    timer = null;
    replaceUrl({ hash: currentMapHash(map) });
  };

  const schedule = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(write, HASH_DEBOUNCE_MS);
  };

  const follow = (): void => {
    const view = parseMapHash(window.location.hash, limits);
    if (view) {
      map.setView(view.center, view.zoom);
    } else {
      replaceUrl({ hash: currentMapHash(map) });
    }
  };

  map.on('moveend', schedule);
  window.addEventListener('hashchange', follow);

  return {
    destroy(): void {
      map.off('moveend', schedule);
      window.removeEventListener('hashchange', follow);
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

export function createSelectionTracker<T = unknown>(keys: readonly string[]): SelectionTracker<T> {
  let openEntries: Array<{ item: T; query: string }> = [];

  const write = (): void => {
    const latest = openEntries[openEntries.length - 1];
    replaceUrl({ search: buildSearch(window.location.search, keys, latest ? latest.query : '') });
  };

  return {
    open(item: T, query: string | null | undefined): boolean {
      openEntries = openEntries.filter((entry) => entry.item !== item);
      if (!query) return false;
      openEntries.push({ item, query });
      write();
      return true;
    },
    close(item: T): boolean {
      const remaining = openEntries.filter((entry) => entry.item !== item);
      if (remaining.length === openEntries.length) return false;
      openEntries = remaining;
      write();
      return true;
    },
    clear(): void {
      openEntries = [];
    },
  };
}

export function trackPopups(
  map: Pick<L.Map, 'on' | 'off'>,
  keys: readonly string[],
  queryFor: (popup: L.Popup) => string | null | undefined,
): DestroyableHandle {
  const tracker = createSelectionTracker<L.Popup>(keys);

  const onOpen = (event: L.PopupEvent): void => {
    tracker.open(event.popup, queryFor(event.popup));
  };

  const onClose = (event: L.PopupEvent): void => {
    tracker.close(event.popup);
  };

  map.on('popupopen', onOpen);
  map.on('popupclose', onClose);

  return {
    destroy(): void {
      map.off('popupopen', onOpen);
      map.off('popupclose', onClose);
      tracker.clear();
    },
  };
}

export function popupCopyButton(popup: L.Popup | null | undefined): HTMLElement | null {
  const el = popup && typeof popup.getElement === 'function' ? popup.getElement() : null;
  return el?.querySelector<HTMLElement>('.popup-copy-link') ?? null;
}

function copyTextWithSelection(text: string): Promise<void> {
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.appendChild(field);
  field.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  document.body.removeChild(field);
  return copied ? Promise.resolve() : Promise.reject(new Error('Copy command was refused.'));
}

export function copyText(text: string): Promise<void> {
  const clipboard = window.navigator?.clipboard;
  if (clipboard && typeof clipboard.writeText === 'function') {
    return clipboard.writeText(text).catch(() => copyTextWithSelection(text));
  }
  return copyTextWithSelection(text);
}

export function cancelCopyFeedback(): void {
  if (!copyFeedback) return;
  clearTimeout(copyFeedback.timer);
  copyFeedback.button.innerHTML = copyFeedback.html;
  copyFeedback.button.classList.remove('is-copied');
  copyFeedback = null;
}

function showCopied(button: HTMLElement): void {
  cancelCopyFeedback();
  copyFeedback = {
    button,
    html: button.innerHTML,
    timer: setTimeout(cancelCopyFeedback, COPIED_FEEDBACK_MS),
  };
  button.innerHTML = '<i class="fas fa-check" aria-hidden="true"></i> Copied';
  button.classList.add('is-copied');
}

export function copyLink(button: HTMLElement, url: string): Promise<boolean> {
  return copyText(url).then(
    () => {
      showCopied(button);
      return true;
    },
    () => {
      showTemporaryMessage(
        `Could not copy the link. Copy it from here: ${escapeHtml(url)}`,
        'warning',
        8000,
      );
      return false;
    },
  );
}

export const Permalinks = Object.freeze({
  HASH_DEBOUNCE_MS,
  COPIED_FEEDBACK_MS,
  parseCsvParam,
  parseMapHash,
  formatMapHash,
  currentMapHash,
  initialMapView,
  encodeParams,
  buildSearch,
  replaceUrl,
  pageUrl,
  stopParams,
  bindMapHash,
  createSelectionTracker,
  trackPopups,
  popupCopyButton,
  copyText,
  copyLink,
  cancelCopyFeedback,
});
