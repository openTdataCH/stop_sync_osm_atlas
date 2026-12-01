/**
 * Coordinates bounds-driven map requests without knowing their URL or payload.
 */
import { isAbortError } from '../shared/utils';

export interface ViewportLoaderMap {
  getBounds(): L.LatLngBounds;
  getZoom(): number;
  on(event: string, handler: (event?: L.LeafletEvent) => void): unknown;
  off(event: string, handler: (event?: L.LeafletEvent) => void): unknown;
}

export interface ViewportBaseContext {
  map: ViewportLoaderMap;
  bounds: L.LatLngBounds;
  zoom: number;
  reason: string;
  force: boolean;
}

export interface ViewportRequestContext extends ViewportBaseContext {
  requestBounds: L.LatLngBounds;
  identity: string | null;
  sequence: number;
  signal: AbortSignal | null;
  cacheHit: boolean;
}

export interface ViewportErrorContext {
  map: ViewportLoaderMap;
  reason: string;
  sequence: number;
  bounds?: L.LatLngBounds;
  requestBounds?: L.LatLngBounds;
  zoom?: number;
  force?: boolean;
  identity?: string | null;
  signal?: AbortSignal | null;
  cacheHit?: boolean;
}

export interface ViewportCacheEntry<TData> {
  data: TData;
  bounds: L.LatLngBounds;
  requestBounds: L.LatLngBounds;
  zoom: number;
  identity: string | null;
}

export interface ViewportShouldLoadContext {
  map: ViewportLoaderMap;
  event: L.LeafletEvent | undefined;
  reason: string;
}

export type ViewportLoadResult<TData> =
  | { status: 'destroyed' }
  | { status: 'paused' }
  | { status: 'cached'; data: TData; context: ViewportRequestContext }
  | { status: 'loaded'; data: TData; context: ViewportRequestContext }
  | { status: 'stale'; data?: TData; error?: unknown; context: ViewportRequestContext }
  | { status: 'error'; error: unknown; context?: ViewportRequestContext };

export interface ReloadOptions {
  force?: boolean;
  reason?: string;
}

export interface ResumeOptions {
  reload?: boolean;
  force?: boolean;
  reason?: string;
}

export interface MapViewportLoaderOptions<TData> {
  map: ViewportLoaderMap;
  load: (context: ViewportRequestContext) => Promise<TData> | TData;
  onData: (data: TData, context: ViewportRequestContext) => void;
  onError?: (error: unknown, context: ViewportErrorContext) => void;
  events?: string | readonly string[];
  debounceMs?: number;
  bufferRatio?: number;
  buildRequestBounds?: (context: ViewportBaseContext) => L.LatLngBounds;
  getRequestIdentity?: (
    context: ViewportBaseContext & { requestBounds: L.LatLngBounds },
  ) => string | null;
  shouldReuse?: (
    cacheEntry: ViewportCacheEntry<TData>,
    context: ViewportBaseContext & { requestBounds: L.LatLngBounds; identity: string | null },
  ) => boolean;
  shouldLoad?: (context: ViewportShouldLoadContext) => boolean;
}

export interface MapViewportLoaderInstance<TData> {
  reload(options?: ReloadOptions | boolean): Promise<ViewportLoadResult<TData>>;
  invalidate(): void;
  pause(): (resumeOptions?: ResumeOptions) => void;
  destroy(): void;
}

export type MapViewportLoader<TData = unknown> = MapViewportLoaderInstance<TData>;

function assertFunction(value: unknown, name: string): void {
  if (typeof value !== 'function') {
    throw new Error(`MapViewportLoader requires options.${name} to be a function.`);
  }
}

function normalizeEvents(events: string | readonly string[] | undefined): string[] {
  if (Array.isArray(events)) return events.slice();
  return String(events || 'moveend zoomend')
    .split(/\s+/)
    .filter(Boolean);
}

function isAbort(error: unknown, controller: AbortController | null | undefined): boolean {
  return isAbortError(error) || Boolean(controller?.signal?.aborted);
}

export function createMapViewportLoader<TData = unknown>(
  options: MapViewportLoaderOptions<TData>,
): MapViewportLoaderInstance<TData> {
  const map = options?.map;
  if (
    !map ||
    typeof map.getBounds !== 'function' ||
    typeof map.getZoom !== 'function' ||
    typeof map.on !== 'function' ||
    typeof map.off !== 'function'
  ) {
    throw new Error('MapViewportLoader requires a Leaflet map with bounds, zoom, on(), and off().');
  }
  assertFunction(options.load, 'load');
  assertFunction(options.onData, 'onData');

  const events = normalizeEvents(options.events);
  const debounceMs = Math.max(0, Number(options.debounceMs) || 0);
  let timerId: number | null = null;
  let sequence = 0;
  let activeRequest: { sequence: number; controller: AbortController } | null = null;
  let cacheEntry: ViewportCacheEntry<TData> | null = null;
  let pauseCount = 0;
  let destroyed = false;

  function clearTimer(): void {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  }

  function abortActive(): void {
    if (!activeRequest) return;
    try {
      activeRequest.controller.abort();
    } catch {
      // Aborting is best-effort. Sequence checks remain authoritative.
    }
    activeRequest = null;
  }

  function supersede(): void {
    sequence += 1;
    abortActive();
  }

  function buildContext(
    reason: string,
    force: boolean,
  ): ViewportBaseContext & { requestBounds: L.LatLngBounds; identity: string | null } {
    const bounds = map.getBounds();
    const zoom = map.getZoom();
    let requestBounds = bounds;
    const baseContext: ViewportBaseContext = {
      map,
      bounds,
      zoom,
      reason,
      force,
    };

    if (typeof options.buildRequestBounds === 'function') {
      requestBounds = options.buildRequestBounds(baseContext);
    } else if (options.bufferRatio != null && bounds && typeof bounds.pad === 'function') {
      requestBounds = bounds.pad(Number(options.bufferRatio) || 0);
    }

    const withBounds = { ...baseContext, requestBounds };
    const identity =
      typeof options.getRequestIdentity === 'function'
        ? options.getRequestIdentity(withBounds)
        : null;
    return { ...withBounds, identity };
  }

  function reportError(error: unknown, context: ViewportErrorContext): void {
    if (typeof options.onError === 'function') {
      options.onError(error, context);
    }
  }

  function commitCached(
    entry: ViewportCacheEntry<TData>,
    context: ViewportRequestContext,
  ): Promise<ViewportLoadResult<TData>> {
    try {
      options.onData(entry.data, context);
      return Promise.resolve({ status: 'cached', data: entry.data, context });
    } catch (error) {
      reportError(error, context);
      return Promise.resolve({ status: 'error', error, context });
    }
  }

  function execute(reason: string, force: boolean): Promise<ViewportLoadResult<TData>> {
    clearTimer();
    if (destroyed) {
      return Promise.resolve({ status: 'destroyed' });
    }
    if (pauseCount > 0) {
      return Promise.resolve({ status: 'paused' });
    }

    supersede();
    const requestSequence = sequence;
    let partialContext: ViewportBaseContext & {
      requestBounds: L.LatLngBounds;
      identity: string | null;
    };
    try {
      partialContext = buildContext(reason || 'reload', force);
    } catch (error) {
      reportError(error, { map, reason: reason || 'reload', sequence: requestSequence });
      return Promise.resolve({ status: 'error', error });
    }

    if (
      !force &&
      cacheEntry &&
      cacheEntry.identity === partialContext.identity &&
      typeof options.shouldReuse === 'function' &&
      options.shouldReuse(cacheEntry, partialContext)
    ) {
      const cachedContext: ViewportRequestContext = {
        ...partialContext,
        sequence: requestSequence,
        signal: null,
        cacheHit: true,
      };
      return commitCached(cacheEntry, cachedContext);
    }

    const controller = new window.AbortController();
    const context: ViewportRequestContext = {
      ...partialContext,
      sequence: requestSequence,
      signal: controller.signal,
      cacheHit: false,
    };
    activeRequest = {
      sequence: requestSequence,
      controller,
    };

    let loadPromise: Promise<TData>;
    try {
      loadPromise = Promise.resolve(options.load(context));
    } catch (error) {
      loadPromise = Promise.reject(error);
    }

    return loadPromise
      .then((data): ViewportLoadResult<TData> => {
        if (destroyed || requestSequence !== sequence) {
          return { status: 'stale', data, context };
        }

        options.onData(data, context);
        if (destroyed || requestSequence !== sequence) {
          return { status: 'stale', data, context };
        }

        cacheEntry = {
          data,
          bounds: context.bounds,
          requestBounds: context.requestBounds,
          zoom: context.zoom,
          identity: context.identity,
        };
        return { status: 'loaded', data, context };
      })
      .catch((error: unknown): ViewportLoadResult<TData> => {
        if (destroyed || requestSequence !== sequence || isAbort(error, controller)) {
          return { status: 'stale', error, context };
        }
        reportError(error, context);
        return { status: 'error', error, context };
      })
      .then((result) => {
        if (activeRequest && activeRequest.sequence === requestSequence) {
          activeRequest = null;
        }
        return result;
      });
  }

  function shouldSchedule(event?: L.LeafletEvent): boolean {
    if (destroyed || pauseCount > 0) return false;
    if (typeof options.shouldLoad === 'function') {
      return (
        options.shouldLoad({
          map,
          event,
          reason: event?.type ? event.type : 'map-event',
        }) !== false
      );
    }
    return true;
  }

  function schedule(event?: L.LeafletEvent): void {
    if (!shouldSchedule(event)) return;
    clearTimer();
    // A viewport event makes the in-flight request obsolete immediately,
    // rather than only after the debounce delay has elapsed.
    supersede();
    const reason = event?.type ? event.type : 'map-event';
    timerId = window.setTimeout(() => {
      timerId = null;
      void execute(reason, false);
    }, debounceMs);
  }

  for (const eventName of events) {
    map.on(eventName, schedule);
  }

  function reload(reloadOptions?: ReloadOptions | boolean): Promise<ViewportLoadResult<TData>> {
    const normalized: ReloadOptions =
      typeof reloadOptions === 'boolean' ? { force: reloadOptions } : (reloadOptions ?? {});
    return execute(normalized.reason || 'reload', Boolean(normalized.force));
  }

  function invalidate(): void {
    if (destroyed) return;
    clearTimer();
    cacheEntry = null;
    supersede();
  }

  function pause(): (resumeOptions?: ResumeOptions) => void {
    if (destroyed) {
      return () => {};
    }
    pauseCount += 1;
    let resumed = false;
    return (resumeOptions?: ResumeOptions): void => {
      if (resumed || destroyed) return;
      resumed = true;
      pauseCount = Math.max(0, pauseCount - 1);
      if (resumeOptions?.reload && pauseCount === 0) {
        void reload({
          force: Boolean(resumeOptions.force),
          reason: resumeOptions.reason || 'resume',
        });
      }
    };
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    clearTimer();
    supersede();
    cacheEntry = null;
    for (const eventName of events) {
      map.off(eventName, schedule);
    }
  }

  return {
    reload,
    invalidate,
    pause,
    destroy,
  };
}

export const MapViewportLoader = Object.freeze({
  create: createMapViewportLoader,
});
