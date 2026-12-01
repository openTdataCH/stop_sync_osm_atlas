import {
  MapViewportLoader,
  createMapViewportLoader,
  type ViewportLoaderMap,
  type ViewportRequestContext,
} from '../../frontend/src/components/map-viewport-loader';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

interface MockBounds {
  name: string;
  pad?: jest.Mock;
}

interface MockViewportMap extends ViewportLoaderMap {
  bounds: MockBounds;
  zoom: number;
  getBounds: jest.Mock;
  getZoom: jest.Mock;
  on: jest.Mock;
  off: jest.Mock;
  emit(eventName: string): void;
}

function createMap(): MockViewportMap {
  const handlers = new Map<string, Set<(event?: L.LeafletEvent) => void>>();
  const initialBounds: MockBounds = {
    name: 'initial',
    pad: jest.fn(),
  };
  initialBounds.pad!.mockReturnValue(initialBounds);

  const map: MockViewportMap = {
    bounds: initialBounds,
    zoom: 12,
    getBounds: jest.fn(() => map.bounds as unknown as L.LatLngBounds),
    getZoom: jest.fn(() => map.zoom),
    on: jest.fn((eventName: string, handler: (event?: L.LeafletEvent) => void) => {
      if (!handlers.has(eventName)) handlers.set(eventName, new Set());
      handlers.get(eventName)!.add(handler);
    }),
    off: jest.fn((eventName: string, handler: (event?: L.LeafletEvent) => void) => {
      handlers.get(eventName)?.delete(handler);
    }),
    emit(eventName: string) {
      Array.from(handlers.get(eventName) ?? []).forEach((handler) =>
        handler({ type: eventName } as unknown as L.LeafletEvent),
      );
    },
  };
  return map;
}

interface MockAbortController {
  signal: { aborted: boolean };
  abort(): void;
}

describe('MapViewportLoader', () => {
  let map: MockViewportMap;
  let abortControllers: MockAbortController[];
  let previousAbortController: typeof window.AbortController;

  beforeEach(() => {
    jest.useFakeTimers();
    abortControllers = [];
    previousAbortController = window.AbortController;
    window.AbortController = class implements MockAbortController {
      signal = { aborted: false };
      constructor() {
        abortControllers.push(this);
      }
      abort() {
        this.signal.aborted = true;
      }
    } as unknown as typeof window.AbortController;
    map = createMap();
  });

  afterEach(() => {
    window.AbortController = previousAbortController;
    jest.useRealTimers();
  });

  test('debounces configured map events and passes explicit request context', async () => {
    const load = jest.fn((_context: ViewportRequestContext) => Promise.resolve({ stops: [] }));
    const onData = jest.fn();
    const loader = MapViewportLoader.create({
      map,
      debounceMs: 180,
      bufferRatio: 0.25,
      getRequestIdentity: () => 'filters:all',
      load,
      onData,
    });

    map.emit('moveend');
    map.emit('zoomend');
    expect(load).not.toHaveBeenCalled();
    jest.advanceTimersByTime(179);
    expect(load).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    await Promise.resolve();
    await Promise.resolve();

    expect(load).toHaveBeenCalledTimes(1);
    expect(map.bounds.pad).toHaveBeenCalledWith(0.25);
    expect(load.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        map,
        bounds: map.bounds,
        requestBounds: map.bounds,
        zoom: 12,
        identity: 'filters:all',
        cacheHit: false,
      }),
    );
    expect(onData).toHaveBeenCalledWith({ stops: [] }, expect.any(Object));
    loader.destroy();
  });

  test('aborts the old request and rejects a late response even when abort is ignored', async () => {
    const first = deferred<{ viewport: string }>();
    const second = deferred<{ viewport: string }>();
    const load = jest
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const onData = jest.fn();
    const loader = createMapViewportLoader<{ viewport: string }>({ map, load, onData });

    const firstRun = loader.reload();
    map.bounds = { name: 'new' };
    map.zoom = 15;
    const secondRun = loader.reload();

    expect(abortControllers[0]?.signal.aborted).toBe(true);
    second.resolve({ viewport: 'new' });
    await expect(secondRun).resolves.toEqual(expect.objectContaining({ status: 'loaded' }));
    first.resolve({ viewport: 'old' });
    await expect(firstRun).resolves.toEqual(expect.objectContaining({ status: 'stale' }));
    expect(onData).toHaveBeenCalledTimes(1);
    expect(onData.mock.calls[0]?.[0]).toEqual({ viewport: 'new' });
  });

  test('reuses only cache accepted by the page hook and invalidates it explicitly', async () => {
    let identity = 'operator:all';
    let requestCount = 0;
    const load = jest.fn((_context: ViewportRequestContext) => {
      requestCount += 1;
      return Promise.resolve({ request: requestCount });
    });
    const onData = jest.fn();
    const loader = MapViewportLoader.create({
      map,
      getRequestIdentity: () => identity,
      // The loader itself must guard request identity before consulting this
      // page-specific bounds policy.
      shouldReuse: () => true,
      load,
      onData,
    });

    await loader.reload();
    await expect(loader.reload()).resolves.toEqual(expect.objectContaining({ status: 'cached' }));
    expect(load).toHaveBeenCalledTimes(1);
    expect(onData).toHaveBeenCalledTimes(2);
    expect((onData.mock.calls[1]?.[1] as { cacheHit: boolean }).cacheHit).toBe(true);

    identity = 'operator:tl';
    await loader.reload();
    expect(load).toHaveBeenCalledTimes(2);

    loader.invalidate();
    await loader.reload();
    expect(load).toHaveBeenCalledTimes(3);
  });

  test('pause tokens suppress programmatic events and destroy removes all listeners', () => {
    const load = jest.fn(() => Promise.resolve([]));
    const loader = MapViewportLoader.create({ map, load, onData: jest.fn() });
    const resume = loader.pause();

    map.emit('moveend');
    jest.runOnlyPendingTimers();
    expect(load).not.toHaveBeenCalled();
    resume();
    map.emit('moveend');
    jest.runOnlyPendingTimers();
    expect(load).toHaveBeenCalledTimes(1);

    loader.destroy();
    expect(map.off).toHaveBeenCalledWith('moveend', expect.any(Function));
    expect(map.off).toHaveBeenCalledWith('zoomend', expect.any(Function));
    map.emit('moveend');
    jest.runOnlyPendingTimers();
    expect(load).toHaveBeenCalledTimes(1);
  });
});
