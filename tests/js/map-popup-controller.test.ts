import {
  MapPopupController,
  createMapPopupController,
  type PopupMarker,
} from '../../frontend/src/components/map-popup-controller';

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

interface MockMarker<TPopup = unknown> extends PopupMarker<TPopup> {
  popup: TPopup | null;
  on: jest.Mock;
  off: jest.Mock;
  bindPopup: jest.Mock;
  getPopup: jest.Mock;
  openPopup: jest.Mock;
  closePopup: jest.Mock;
  unbindPopup: jest.Mock;
  isPopupOpen: jest.Mock;
  emit(eventName: string): void;
  listenerCount(eventName: string): number;
}

function createMarker<TPopup = unknown>(
  options: { leafletPopupClicks?: boolean } = {},
): MockMarker<TPopup> {
  const handlers = new Map<string, Set<() => void>>();
  let popupOpen = false;
  let leafletClickHandler: (() => void) | null = null;

  const marker: MockMarker<TPopup> = {
    popup: null,
    on: jest.fn((eventName: string, handler: () => void) => {
      if (!handlers.has(eventName)) handlers.set(eventName, new Set());
      handlers.get(eventName)!.add(handler);
      return marker;
    }),
    off: jest.fn((eventName: string, handler: () => void) => {
      handlers.get(eventName)?.delete(handler);
      return marker;
    }),
    bindPopup: jest.fn((popup: TPopup) => {
      marker.popup = popup;
      if (options.leafletPopupClicks && !leafletClickHandler) {
        leafletClickHandler = () => {
          if (popupOpen) marker.closePopup();
          else marker.openPopup();
        };
        marker.on('click', leafletClickHandler);
      }
      return marker;
    }),
    getPopup: jest.fn(() => marker.popup),
    openPopup: jest.fn(() => {
      popupOpen = true;
      return marker;
    }),
    closePopup: jest.fn(() => {
      popupOpen = false;
      return marker;
    }),
    unbindPopup: jest.fn(() => {
      if (leafletClickHandler) {
        marker.off('click', leafletClickHandler);
        leafletClickHandler = null;
      }
      marker.popup = null;
      popupOpen = false;
      return marker;
    }),
    isPopupOpen: jest.fn(() => popupOpen),
    emit(eventName: string) {
      Array.from(handlers.get(eventName) ?? []).forEach((handler) => handler());
    },
    listenerCount(eventName: string) {
      return handlers.get(eventName)?.size ?? 0;
    },
  };
  return marker;
}

interface MockAbortController {
  signal: { aborted: boolean };
  abort(): void;
}

describe('MapPopupController', () => {
  let abortControllers: MockAbortController[];
  let previousAbortController: typeof window.AbortController;

  beforeEach(() => {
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
  });

  afterEach(() => {
    window.AbortController = previousAbortController;
  });

  test('deduplicates a concurrent entity load across markers', async () => {
    const pending = deferred<{ name: string }>();
    const load = jest.fn(() => pending.promise);
    const render = jest.fn((payload: { name: string }) => `<p>${payload.name}</p>`);
    const createPopup = jest.fn((html: L.Content) => ({ html }));
    const controller = MapPopupController.create<
      { name: string },
      string,
      { html: L.Content },
      MockMarker<{ html: L.Content }>
    >({ load, render, createPopup });
    const first = createMarker<{ html: L.Content }>();
    const second = createMarker<{ html: L.Content }>();
    controller.attach(first, { key: 'atlas:a' });
    controller.attach(second, { key: 'atlas:a' });

    const firstOpen = controller.open(first);
    const secondOpen = controller.open(second);
    expect(load).toHaveBeenCalledTimes(1);

    pending.resolve({ name: 'Lausanne' });
    await Promise.all([firstOpen, secondOpen]);
    expect(render).toHaveBeenCalledTimes(2);
    expect(first.openPopup).toHaveBeenCalledTimes(1);
    expect(second.openPopup).toHaveBeenCalledTimes(1);
    expect(first.popup?.html).toBe('<p>Lausanne</p>');
  });

  test('keeps an attached popup when the same marker is updated', async () => {
    const load = jest.fn(() => Promise.resolve({ name: 'Initial' }));
    const marker = createMarker<string>();
    const controller = createMapPopupController<
      { name: string },
      string,
      string,
      MockMarker<string>
    >({
      load,
      render: (payload) => payload.name,
    });
    controller.attach(marker, { key: 'gtfs:1' });
    await controller.open(marker);
    const popup = marker.popup;

    controller.attach(marker, {
      key: 'gtfs:1',
      render: (payload) => `Updated ${payload.name}`,
    });
    await controller.open(marker);

    expect(marker.listenerCount('click')).toBe(1);
    expect(marker.popup).toBe(popup);
    expect(load).toHaveBeenCalledTimes(1);
    // The popup is still open: opening it again would rebuild its content.
    expect(marker.isPopupOpen()).toBe(true);
    expect(marker.openPopup).toHaveBeenCalledTimes(1);
  });

  test('lets Leaflet reopen a loaded popup without toggling it closed again', async () => {
    const marker = createMarker<string>({ leafletPopupClicks: true });
    const controller = MapPopupController.create<
      { name: string },
      string,
      string,
      MockMarker<string>
    >({
      load: () => Promise.resolve({ name: 'Loaded' }),
      render: (payload) => payload.name,
    });
    controller.attach(marker, { key: 'atlas:a' });
    await controller.open(marker);
    marker.closePopup();
    marker.openPopup.mockClear();
    marker.closePopup.mockClear();

    marker.emit('click');

    expect(marker.isPopupOpen()).toBe(true);
    expect(marker.openPopup).toHaveBeenCalledTimes(1);
    expect(marker.closePopup).not.toHaveBeenCalled();
  });

  test('transfers an open cached popup to a same-key replacement marker', async () => {
    const load = jest.fn(() => Promise.resolve({ name: 'Lausanne' }));
    const controller = MapPopupController.create<
      { name: string },
      string,
      string,
      MockMarker<string>
    >({
      load,
      render: (payload) => payload.name,
    });
    const circleMarker = createMarker<string>();
    const labelMarker = createMarker<string>();
    controller.attach(circleMarker, { key: 'atlas:a' });
    await controller.open(circleMarker);
    controller.attach(labelMarker, { key: 'atlas:a' });

    await controller.transfer(circleMarker, labelMarker);

    expect(controller.has(circleMarker)).toBe(false);
    expect(controller.has(labelMarker)).toBe(true);
    expect(circleMarker.isPopupOpen()).toBe(false);
    expect(labelMarker.isPopupOpen()).toBe(true);
    expect(labelMarker.popup).toBe('Lausanne');
    expect(load).toHaveBeenCalledTimes(1);
  });

  test('hands the open popup itself to a replacement marker, so it keeps its view and place', async () => {
    interface TransferablePopup {
      content: L.Content;
      setSource: jest.Mock;
    }
    const load = jest.fn(() => Promise.resolve({ name: 'Lausanne' }));
    const controller = MapPopupController.create<
      { name: string },
      string,
      TransferablePopup,
      MockMarker<TransferablePopup>
    >({
      load,
      render: (payload) => payload.name,
      createPopup: (content) => ({ content, setSource: jest.fn() }),
    });
    const circleMarker = createMarker<TransferablePopup>();
    const labelMarker = createMarker<TransferablePopup>();
    controller.attach(circleMarker, { key: 'atlas:a' });
    await controller.open(circleMarker);
    const popup = circleMarker.popup!;
    controller.attach(labelMarker, { key: 'atlas:a' });

    await controller.transfer(circleMarker, labelMarker);

    expect(labelMarker.popup).toBe(popup);
    expect(popup.setSource).toHaveBeenCalledWith(labelMarker);
    expect(circleMarker.unbindPopup).toHaveBeenCalled();
    expect(labelMarker.openPopup).not.toHaveBeenCalled();
    expect(controller.has(circleMarker)).toBe(false);
    labelMarker.emit('click');
    expect(load).toHaveBeenCalledTimes(1);
  });

  test('a popup still loading when its marker is replaced opens on the replacement', async () => {
    const pending = deferred<{ name: string }>();
    const load = jest.fn(() => pending.promise);
    const controller = MapPopupController.create<
      { name: string },
      string,
      string,
      MockMarker<string>
    >({
      load,
      render: (payload) => payload.name,
    });
    const circleMarker = createMarker<string>();
    const labelMarker = createMarker<string>();
    controller.attach(circleMarker, { key: 'atlas:a' });
    void controller.open(circleMarker);
    controller.attach(labelMarker, { key: 'atlas:a' });

    const transferred = controller.transfer(circleMarker, labelMarker);
    pending.resolve({ name: 'Lausanne' });
    await transferred;

    expect(labelMarker.isPopupOpen()).toBe(true);
    expect(labelMarker.popup).toBe('Lausanne');
    expect(circleMarker.isPopupOpen()).toBe(false);
    expect(load).toHaveBeenCalledTimes(1);
  });

  test('allows retry after an error and exposes a small error popup', async () => {
    const load = jest
      .fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({ name: 'Recovered' });
    const onError = jest.fn();
    const marker = createMarker<string>();
    const controller = MapPopupController.create<
      { name: string },
      string,
      string,
      MockMarker<string>
    >({
      load,
      render: (payload) => payload.name,
      onError,
    });
    controller.attach(marker, { key: 'atlas:a' });

    await expect(controller.open(marker)).resolves.toEqual(
      expect.objectContaining({ status: 'error' }),
    );
    expect(onError).toHaveBeenCalledTimes(1);
    expect(marker.popup).toContain('Click the marker to retry');

    await expect(controller.open(marker)).resolves.toEqual(
      expect.objectContaining({ status: 'loaded' }),
    );
    expect(load).toHaveBeenCalledTimes(2);
    expect(marker.closePopup).toHaveBeenCalledTimes(1);
    expect(marker.popup).toBe('Recovered');
  });

  test('detects an aborted request using the local controller even after requests map cleanup', async () => {
    const pending = deferred<{ name: string }>();
    const onError = jest.fn();
    const marker = createMarker<string>();
    const controller = MapPopupController.create<
      { name: string },
      string,
      string,
      MockMarker<string>
    >({
      load: () => pending.promise,
      render: (payload) => payload.name,
      onError,
    });
    controller.attach(marker, { key: 'atlas:a' });

    const opening = controller.open(marker);
    // Abort the active request's controller directly, then reject with a generic Error.
    abortControllers[0]!.abort();
    pending.reject(new Error('stream closed'));

    await expect(opening).resolves.toEqual(expect.objectContaining({ status: 'aborted' }));
    expect(onError).not.toHaveBeenCalled();
    expect(marker.popup).toBeNull();
  });

  test('detaching aborts an orphaned load and a late result cannot open the marker', async () => {
    const pending = deferred<{ name: string }>();
    const marker = createMarker<string>();
    const controller = MapPopupController.create<
      { name: string },
      string,
      string,
      MockMarker<string>
    >({
      load: () => pending.promise,
      render: (payload) => payload.name,
    });
    controller.attach(marker, { key: 'atlas:a' });
    const opening = controller.open(marker);

    expect(controller.detach(marker)).toBe(true);
    expect(abortControllers[0]?.signal.aborted).toBe(true);
    expect(marker.listenerCount('click')).toBe(0);
    pending.resolve({ name: 'Too late' });
    await expect(opening).resolves.toEqual(expect.objectContaining({ status: 'removed' }));
    expect(marker.openPopup).not.toHaveBeenCalled();
    expect(controller.has(marker)).toBe(false);
  });

  test('cache invalidation also rejects obsolete asynchronous rendering', async () => {
    const staleRender = deferred<string>();
    const load = jest
      .fn()
      .mockResolvedValueOnce({ name: 'Stale' })
      .mockResolvedValueOnce({ name: 'Fresh' });
    const render = jest
      .fn<Promise<string> | string, [{ name: string }]>()
      .mockImplementationOnce(() => staleRender.promise)
      .mockImplementationOnce((payload) => payload.name);
    const marker = createMarker<string>();
    const controller = MapPopupController.create<
      { name: string },
      string,
      string,
      MockMarker<string>
    >({
      cache: 'content',
      load,
      render,
    });
    controller.attach(marker, { key: 'atlas:a' });

    const obsoleteOpen = controller.open(marker);
    await Promise.resolve();
    await Promise.resolve();
    controller.invalidate('atlas:a');
    staleRender.resolve('Stale');
    await expect(obsoleteOpen).resolves.toEqual(expect.objectContaining({ status: 'removed' }));

    await controller.open(marker);
    expect(load).toHaveBeenCalledTimes(2);
    expect(marker.popup).toBe('Fresh');
  });

  test('destroy detaches every listener and rejects later attachment clearly', () => {
    const controller = MapPopupController.create<
      Record<string, never>,
      string,
      string,
      MockMarker<string>
    >({
      load: () => Promise.resolve({}),
      render: () => 'content',
    });
    const first = createMarker<string>();
    const second = createMarker<string>();
    controller.attach(first, { key: 'atlas:a' });
    controller.attach(second, { key: 'atlas:b' });

    controller.destroy();
    expect(first.listenerCount('click')).toBe(0);
    expect(second.listenerCount('click')).toBe(0);
    expect(() => controller.attach(createMarker<string>(), { key: 'atlas:c' })).toThrow(
      'destroyed',
    );
  });
});
