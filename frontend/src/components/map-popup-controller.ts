/**
 * Configurable lazy popup loading for Leaflet markers.
 *
 * Transport, URL construction, payload interpretation, and popup presentation
 * are injected by page adapters. This component owns request deduplication,
 * marker lifetime checks, optional caching, retry, and cleanup.
 */
import { isAbortError } from '../shared/utils';
import type { DraggablePopupInstance } from './move-popup';

export type PopupCacheOption = 'payload' | 'content' | false | null;

export interface PopupMarker<TPopup = L.Popup | L.Content> {
  on(event: string, handler: () => void): unknown;
  off(event: string, handler: () => void): unknown;
  bindPopup(popup: TPopup): unknown;
  openPopup(): unknown;
  closePopup?(): unknown;
  unbindPopup?(): unknown;
  getPopup?(): TPopup | null | undefined;
  isPopupOpen?(): boolean;
}

export interface PopupCallbackContext<TMarker> {
  key: string;
  marker: TMarker;
}

export interface PopupLoadContext<TMarker> extends PopupCallbackContext<TMarker> {
  signal: AbortSignal;
}

export type TransientPopupContent<TMarker> =
  | L.Content
  | false
  | null
  | ((context: PopupCallbackContext<TMarker>) => L.Content | false | null);

export interface MapPopupControllerDefaultOptions<
  TPayload = unknown,
  TContent extends L.Content = string,
  TPopup = L.Popup | L.Content,
  TMarker extends PopupMarker<TPopup> = PopupMarker<TPopup>,
> {
  cache?: PopupCacheOption;
  event?: string;
  retainCacheOnDetach?: boolean;
  errorContent?: TransientPopupContent<TMarker>;
  load?: (context: PopupLoadContext<TMarker>) => Promise<TPayload> | TPayload;
  render?: (
    payload: TPayload,
    context: PopupCallbackContext<TMarker>,
  ) => Promise<TContent> | TContent;
  createPopup?: (content: L.Content, context: PopupCallbackContext<TMarker>) => TPopup;
  onError?: (error: unknown, context: PopupCallbackContext<TMarker>) => void;
}

export interface MapPopupBindingOptions<
  TPayload = unknown,
  TContent extends L.Content = string,
  TPopup = L.Popup | L.Content,
  TMarker extends PopupMarker<TPopup> = PopupMarker<TPopup>,
> extends MapPopupControllerDefaultOptions<TPayload, TContent, TPopup, TMarker> {
  key: string | number;
}

export type PopupOpenResult<TContent = string> =
  | { status: 'removed'; error?: unknown }
  | { status: 'opened' }
  | { status: 'loaded'; content: TContent }
  | { status: 'aborted'; error: unknown }
  | { status: 'error'; error: unknown };

export type PopupTransferResult<TContent = string> =
  | { status: 'transferred' }
  | PopupOpenResult<TContent>;

export interface MapPopupControllerInstance<
  TPayload = unknown,
  TContent extends L.Content = string,
  TPopup = L.Popup | L.Content,
  TMarker extends PopupMarker<TPopup> = PopupMarker<TPopup>,
> {
  attach(
    marker: TMarker,
    options: MapPopupBindingOptions<TPayload, TContent, TPopup, TMarker>,
  ): void;
  open(marker: TMarker): Promise<PopupOpenResult<TContent>>;
  transfer(
    oldMarker: TMarker,
    replacementMarker: TMarker,
  ): Promise<PopupTransferResult<TContent>>;
  detach(marker: TMarker): boolean;
  remove(key: string | number): void;
  invalidate(key?: string | number | null): void;
  destroy(): void;
  has(marker: TMarker): boolean;
}

export type MapPopupController<
  TPayload = unknown,
  TContent extends L.Content = string,
  TPopup = L.Popup | L.Content,
  TMarker extends PopupMarker<TPopup> = PopupMarker<TPopup>,
> = MapPopupControllerInstance<TPayload, TContent, TPopup, TMarker>;

interface ResolvedBindingOptions<
  TPayload,
  TContent extends L.Content,
  TPopup,
  TMarker extends PopupMarker<TPopup>,
> extends MapPopupBindingOptions<TPayload, TContent, TPopup, TMarker> {
  load: (context: PopupLoadContext<TMarker>) => Promise<TPayload> | TPayload;
  render: (
    payload: TPayload,
    context: PopupCallbackContext<TMarker>,
  ) => Promise<TContent> | TContent;
}

interface PopupBinding<
  TPayload,
  TContent extends L.Content,
  TPopup,
  TMarker extends PopupMarker<TPopup>,
> {
  marker: TMarker;
  key: string;
  options: ResolvedBindingOptions<TPayload, TContent, TPopup, TMarker>;
  event: string;
  handler: () => void;
  active: boolean;
  loaded: boolean;
  openingPromise: Promise<PopupOpenResult<TContent>> | null;
  generation: number;
}

interface PendingPopupRequest<TPayload> {
  key: string;
  controller: AbortController;
  promise: Promise<TPayload>;
}

type CacheEntry<TPayload, TContent> =
  | { kind: 'payload'; value: TPayload }
  | { kind: 'content'; value: TContent };

function cacheMode(value: PopupCacheOption | undefined): 'payload' | 'content' | false {
  if (value === false || value === null) return false;
  if (value === 'content') return 'content';
  return 'payload';
}

function isAbort(error: unknown, controller: AbortController | null | undefined): boolean {
  return isAbortError(error) || Boolean(controller?.signal?.aborted);
}

function validateMarker<TPopup>(marker: PopupMarker<TPopup> | null | undefined): void {
  if (
    !marker ||
    typeof marker.on !== 'function' ||
    typeof marker.off !== 'function' ||
    typeof marker.bindPopup !== 'function' ||
    typeof marker.openPopup !== 'function'
  ) {
    throw new Error('MapPopupController requires a Leaflet marker with popup and event methods.');
  }
}

function validateBindingOptions<
  TPayload,
  TContent extends L.Content,
  TPopup,
  TMarker extends PopupMarker<TPopup>,
>(
  options: MapPopupBindingOptions<TPayload, TContent, TPopup, TMarker> | null | undefined,
): asserts options is ResolvedBindingOptions<TPayload, TContent, TPopup, TMarker> {
  if (!options || options.key == null || options.key === '') {
    throw new Error('MapPopupController.attach() requires a stable entity key.');
  }
  if (typeof options.load !== 'function') {
    throw new Error(
      `MapPopupController requires a load() callback for key "${String(options.key)}".`,
    );
  }
  if (typeof options.render !== 'function') {
    throw new Error(
      `MapPopupController requires a render() callback for key "${String(options.key)}".`,
    );
  }
}

function hasSetSource<TMarker>(
  popup: unknown,
): popup is Pick<DraggablePopupInstance, 'setSource'> & { setSource(layer: TMarker): unknown } {
  return (
    popup != null &&
    typeof popup === 'object' &&
    typeof (popup as { setSource?: unknown }).setSource === 'function'
  );
}

export function createMapPopupController<
  TPayload = unknown,
  TContent extends L.Content = string,
  TPopup = L.Popup | L.Content,
  TMarker extends PopupMarker<TPopup> = PopupMarker<TPopup>,
>(
  defaultOptionsInput?: MapPopupControllerDefaultOptions<TPayload, TContent, TPopup, TMarker>,
): MapPopupControllerInstance<TPayload, TContent, TPopup, TMarker> {
  const defaultOptions: MapPopupControllerDefaultOptions<TPayload, TContent, TPopup, TMarker> = {
    cache: 'payload',
    event: 'click',
    retainCacheOnDetach: false,
    errorContent: 'Unable to load details. Click the marker to retry.',
    ...defaultOptionsInput,
  };

  type Binding = PopupBinding<TPayload, TContent, TPopup, TMarker>;

  const bindings = new Map<TMarker, Binding>();
  const bindingsByKey = new Map<string, Set<Binding>>();
  const requests = new Map<string, PendingPopupRequest<TPayload>>();
  const cache = new Map<string, CacheEntry<TPayload, TContent>>();
  let destroyed = false;

  function assertActive(): void {
    if (destroyed) {
      throw new Error('MapPopupController has been destroyed.');
    }
  }

  function getKeyBindings(key: string): Set<Binding> {
    let keyBindings = bindingsByKey.get(key);
    if (!keyBindings) {
      keyBindings = new Set<Binding>();
      bindingsByKey.set(key, keyBindings);
    }
    return keyBindings;
  }

  function isCurrent(binding: Binding, generation: number): boolean {
    return (
      !destroyed &&
      binding.active &&
      binding.generation === generation &&
      bindings.get(binding.marker) === binding
    );
  }

  function popupContext(binding: Binding): PopupCallbackContext<TMarker> {
    return {
      key: binding.key,
      marker: binding.marker,
    };
  }

  function closeExistingPopup(marker: TMarker): void {
    if (
      typeof marker.closePopup === 'function' &&
      typeof marker.getPopup === 'function' &&
      marker.getPopup()
    ) {
      marker.closePopup();
    }
  }

  function bindContent(binding: Binding, content: TContent, generation: number): boolean {
    if (!isCurrent(binding, generation)) return false;
    const popup: TPopup =
      typeof binding.options.createPopup === 'function'
        ? binding.options.createPopup(content, popupContext(binding))
        : (content as unknown as TPopup);
    if (popup == null) {
      throw new Error(
        `MapPopupController createPopup() returned no popup for key "${binding.key}".`,
      );
    }
    if (!isCurrent(binding, generation)) return false;
    closeExistingPopup(binding.marker);
    binding.marker.bindPopup(popup);
    binding.loaded = true;
    binding.marker.openPopup();
    return true;
  }

  function isPopupOpen(marker: TMarker): boolean {
    return typeof marker.isPopupOpen === 'function' && marker.isPopupOpen();
  }

  function hasLoadedPopup(binding: Binding): boolean {
    return (
      binding.loaded &&
      (typeof binding.marker.getPopup !== 'function' || Boolean(binding.marker.getPopup()))
    );
  }

  function showTransientContent(
    binding: Binding,
    content: TransientPopupContent<TMarker> | undefined,
    generation: number,
  ): void {
    if (content == null || content === false || !isCurrent(binding, generation)) return;
    try {
      const rendered = typeof content === 'function' ? content(popupContext(binding)) : content;
      if (rendered == null || rendered === false) return;
      const popup: TPopup =
        typeof binding.options.createPopup === 'function'
          ? binding.options.createPopup(rendered, popupContext(binding))
          : (rendered as unknown as TPopup);
      if (!isCurrent(binding, generation)) return;
      closeExistingPopup(binding.marker);
      binding.marker.bindPopup(popup);
      binding.marker.openPopup();
    } catch (error) {
      if (typeof console.error === 'function') {
        console.error('Failed to render popup state.', error);
      }
    }
  }

  function startRequest(binding: Binding): PendingPopupRequest<TPayload> {
    const existing = requests.get(binding.key);
    if (existing) return existing;

    const controller = new window.AbortController();
    let result: Promise<TPayload> | TPayload;
    try {
      result = binding.options.load({
        key: binding.key,
        marker: binding.marker,
        signal: controller.signal,
      });
    } catch (error) {
      result = Promise.reject(error);
    }

    const request: PendingPopupRequest<TPayload> = {
      key: binding.key,
      controller,
      promise: Promise.resolve() as unknown as Promise<TPayload>,
    };
    requests.set(binding.key, request);

    request.promise = Promise.resolve(result)
      .then((payload) => {
        if (requests.get(binding.key) === request && !destroyed) {
          if (cacheMode(binding.options.cache) === 'payload') {
            cache.set(binding.key, { kind: 'payload', value: payload });
          }
          requests.delete(binding.key);
        }
        return payload;
      })
      .catch((error: unknown) => {
        if (requests.get(binding.key) === request) {
          requests.delete(binding.key);
        }
        throw error;
      });

    return request;
  }

  function resolveContent(
    binding: Binding,
    generation: number,
  ): { promise: Promise<TContent>; controller: AbortController | null } {
    const cached = cache.get(binding.key);
    if (cached && cached.kind === 'content') {
      return { promise: Promise.resolve(cached.value), controller: null };
    }

    let payloadPromise: Promise<TPayload>;
    let controller: AbortController | null = null;
    if (cached && cached.kind === 'payload') {
      payloadPromise = Promise.resolve(cached.value);
    } else {
      const request = startRequest(binding);
      payloadPromise = request.promise;
      controller = request.controller;
    }

    const promise = payloadPromise
      .then((payload) => Promise.resolve(binding.options.render(payload, popupContext(binding))))
      .then((content) => {
        if (cacheMode(binding.options.cache) === 'content' && isCurrent(binding, generation)) {
          cache.set(binding.key, { kind: 'content', value: content });
        }
        return content;
      });

    return { promise, controller };
  }

  function openBinding(binding: Binding | undefined): Promise<PopupOpenResult<TContent>> {
    if (!binding || !binding.active || destroyed) {
      return Promise.resolve({ status: 'removed' });
    }
    if (hasLoadedPopup(binding)) {
      // Opening an open popup again would rebuild its content.
      if (!isPopupOpen(binding.marker)) binding.marker.openPopup();
      return Promise.resolve({ status: 'opened' });
    }
    if (binding.openingPromise) return binding.openingPromise;

    const generation = binding.generation;
    const { promise: contentPromise, controller: requestController } = resolveContent(
      binding,
      generation,
    );

    const promise = contentPromise
      .then((content): PopupOpenResult<TContent> => {
        if (!isCurrent(binding, generation)) {
          return { status: 'removed' };
        }
        bindContent(binding, content, generation);
        return { status: 'loaded', content };
      })
      .catch((error: unknown): PopupOpenResult<TContent> => {
        if (!isCurrent(binding, generation)) {
          return { status: 'removed', error };
        }
        if (isAbort(error, requestController)) {
          return { status: 'aborted', error };
        }
        if (typeof binding.options.onError === 'function') {
          binding.options.onError(error, popupContext(binding));
        }
        showTransientContent(binding, binding.options.errorContent, generation);
        return { status: 'error', error };
      });

    const trackedPromise = promise.then((result) => {
      if (binding.openingPromise === trackedPromise) {
        binding.openingPromise = null;
      }
      return result;
    });
    binding.openingPromise = trackedPromise;
    return trackedPromise;
  }

  function attach(
    marker: TMarker,
    bindingOptions: MapPopupBindingOptions<TPayload, TContent, TPopup, TMarker>,
  ): void {
    assertActive();
    validateMarker(marker);
    const existing = bindings.get(marker);

    if (existing && String(bindingOptions?.key) === existing.key) {
      const merged: MapPopupBindingOptions<TPayload, TContent, TPopup, TMarker> = {
        ...existing.options,
        ...bindingOptions,
      };
      validateBindingOptions(merged);
      const nextEvent = merged.event || 'click';
      if (nextEvent !== existing.event) {
        marker.off(existing.event, existing.handler);
        existing.event = nextEvent;
        marker.on(existing.event, existing.handler);
      }
      existing.options = merged;
      return;
    }

    if (existing) detach(marker);
    const merged: MapPopupBindingOptions<TPayload, TContent, TPopup, TMarker> = {
      ...defaultOptions,
      ...bindingOptions,
    };
    validateBindingOptions(merged);

    const binding: Binding = {
      marker,
      key: String(merged.key),
      options: merged,
      event: merged.event || 'click',
      handler: () => {
        // bindPopup() installs Leaflet's own click handler after this
        // lazy-loading handler. Once content is loaded, let Leaflet own
        // click-to-open/close behavior (MapRenderer.createEntityMarker
        // makes circle markers close on a second click too); opening
        // here first would make Leaflet read the same click as a close.
        if (binding.event === 'click' && hasLoadedPopup(binding)) return;
        void openBinding(binding);
      },
      active: true,
      loaded: false,
      openingPromise: null,
      generation: 0,
    };

    bindings.set(marker, binding);
    getKeyBindings(binding.key).add(binding);
    marker.on(binding.event, binding.handler);
  }

  function abortRequestForKey(key: string): void {
    const request = requests.get(key);
    if (!request) return;
    requests.delete(key);
    try {
      request.controller.abort();
    } catch {
      // The lifetime check still prevents a late result from opening.
    }
  }

  function detach(marker: TMarker): boolean {
    const binding = bindings.get(marker);
    if (!binding) return false;

    binding.active = false;
    binding.generation += 1;
    binding.openingPromise = null;
    marker.off(binding.event, binding.handler);
    if (typeof marker.closePopup === 'function') marker.closePopup();
    if (typeof marker.unbindPopup === 'function') marker.unbindPopup();
    bindings.delete(marker);

    const keyBindings = bindingsByKey.get(binding.key);
    if (keyBindings) {
      keyBindings.delete(binding);
      if (keyBindings.size === 0) {
        bindingsByKey.delete(binding.key);
        abortRequestForKey(binding.key);
        if (!binding.options.retainCacheOnDetach) {
          cache.delete(binding.key);
        }
      }
    }
    return true;
  }

  function moveOpenPopup(popup: TPopup, marker: TMarker): void {
    if (hasSetSource<TMarker>(popup)) {
      popup.setSource(marker);
    } else {
      marker.openPopup();
    }
  }

  function transfer(
    oldMarker: TMarker,
    replacementMarker: TMarker,
  ): Promise<PopupTransferResult<TContent>> {
    assertActive();
    const oldBinding = bindings.get(oldMarker);
    const replacementBinding = bindings.get(replacementMarker);
    if (!oldBinding || !replacementBinding || oldBinding.key !== replacementBinding.key) {
      throw new Error(
        'MapPopupController.transfer() requires two attached markers with the same entity key.',
      );
    }

    const wasOpen = isPopupOpen(oldMarker);
    const wasOpening = Boolean(oldBinding.openingPromise);
    const popup =
      hasLoadedPopup(oldBinding) && typeof oldMarker.getPopup === 'function'
        ? oldMarker.getPopup()
        : null;
    if (popup != null && typeof oldMarker.unbindPopup === 'function') {
      // The replacement takes over the popup itself, so an open popup
      // stays where it is, with its view, width and drag offset.
      // Unbinding first keeps detach() and the old marker's removal
      // from closing it.
      oldMarker.unbindPopup();
      replacementMarker.bindPopup(popup);
      replacementBinding.loaded = true;
      detach(oldMarker);
      if (wasOpen) moveOpenPopup(popup, replacementMarker);
      return Promise.resolve({ status: 'transferred' });
    }
    detach(oldMarker);
    // A popup still loading opens on the replacement; the request goes on.
    if (wasOpen || wasOpening) return openBinding(replacementBinding);
    return Promise.resolve({ status: 'transferred' });
  }

  function remove(key: string | number): void {
    const normalizedKey = String(key);
    const keyBindings = bindingsByKey.get(normalizedKey);
    if (keyBindings) {
      for (const binding of Array.from(keyBindings)) {
        detach(binding.marker);
      }
    }
    abortRequestForKey(normalizedKey);
    cache.delete(normalizedKey);
  }

  function resetBinding(binding: Binding): void {
    binding.generation += 1;
    binding.loaded = false;
    binding.openingPromise = null;
    if (typeof binding.marker.closePopup === 'function') binding.marker.closePopup();
    if (typeof binding.marker.unbindPopup === 'function') binding.marker.unbindPopup();
  }

  function invalidate(key?: string | number | null): void {
    if (key != null) {
      const normalizedKey = String(key);
      abortRequestForKey(normalizedKey);
      cache.delete(normalizedKey);
      const keyBindings = bindingsByKey.get(normalizedKey);
      if (keyBindings) {
        Array.from(keyBindings).forEach(resetBinding);
      }
      return;
    }

    Array.from(requests.keys()).forEach(abortRequestForKey);
    cache.clear();
    Array.from(bindings.values()).forEach(resetBinding);
  }

  function destroy(): void {
    if (destroyed) return;
    Array.from(bindings.keys()).forEach(detach);
    Array.from(requests.keys()).forEach(abortRequestForKey);
    cache.clear();
    destroyed = true;
  }

  return {
    attach,
    open: (marker: TMarker) => openBinding(bindings.get(marker)),
    transfer,
    detach,
    remove,
    invalidate,
    destroy,
    has: (marker: TMarker) => bindings.has(marker),
  };
}

export const MapPopupController = Object.freeze({
  create: createMapPopupController,
});
