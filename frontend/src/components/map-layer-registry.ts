/**
 * Reconciles Leaflet layers by stable entity key.
 *
 * Page controllers own descriptor construction and marker factories. The
 * registry only decides whether a layer can be reused, must be replaced, or
 * is no longer present.
 */

export interface LayerDescriptor {
  key: string | number;
  renderSignature: string;
  position: L.LatLngExpression | readonly [number, number];
}

export interface RegistryLayerGroup<TLayer extends L.Layer = L.Layer> {
  addLayer(layer: TLayer): unknown;
  removeLayer(layer: TLayer): unknown;
}

export interface LayerRemovalDetails<
  TDescriptor extends LayerDescriptor,
  TLayer extends L.Layer,
  TContext = unknown,
> {
  key: string;
  reason: string;
  context: TContext | undefined;
  replacementLayer: TLayer | null;
  replacementDescriptor: TDescriptor | null;
}

export interface MapLayerRegistryOptions<
  TDescriptor extends LayerDescriptor = LayerDescriptor,
  TLayer extends L.Layer = L.Layer,
  TContext = unknown,
> {
  layerGroup: RegistryLayerGroup<TLayer>;
  create: (descriptor: TDescriptor, context: TContext | undefined) => TLayer;
  update?: (
    layer: TLayer,
    nextDescriptor: TDescriptor,
    previousDescriptor: TDescriptor,
    context: TContext | undefined,
  ) => void;
  onRemove?: (
    layer: TLayer,
    descriptor: TDescriptor,
    details: LayerRemovalDetails<TDescriptor, TLayer, TContext>,
  ) => void;
}

export interface ReconcileResult {
  created: string[];
  updated: string[];
  replaced: string[];
  removed: string[];
  size: number;
}

export interface MapLayerRegistryInstance<
  TDescriptor extends LayerDescriptor = LayerDescriptor,
  TLayer extends L.Layer = L.Layer,
  TContext = unknown,
> {
  reconcile(descriptors: readonly TDescriptor[], context?: TContext): ReconcileResult;
  get(key: string | number): TLayer | null;
  getDescriptor(key: string | number): TDescriptor | null;
  has(key: string | number): boolean;
  size(): number;
  keys(): string[];
  clear(reason?: string, context?: TContext): string[];
  destroy(): void;
}

export type MapLayerRegistry<
  TDescriptor extends LayerDescriptor = LayerDescriptor,
  TLayer extends L.Layer = L.Layer,
  TContext = unknown,
> = MapLayerRegistryInstance<TDescriptor, TLayer, TContext>;

interface RegistryEntry<TDescriptor extends LayerDescriptor, TLayer extends L.Layer> {
  key: string;
  layer: TLayer;
  descriptor: TDescriptor;
}

interface NormalizedDescriptor<TDescriptor extends LayerDescriptor> {
  key: string;
  descriptor: TDescriptor;
}

function assertFunction(value: unknown, name: string): void {
  if (typeof value !== 'function') {
    throw new Error(`MapLayerRegistry requires options.${name} to be a function.`);
  }
}

function assertLayerGroup<TLayer extends L.Layer>(
  layerGroup: RegistryLayerGroup<TLayer> | null | undefined,
): void {
  if (
    !layerGroup ||
    typeof layerGroup.addLayer !== 'function' ||
    typeof layerGroup.removeLayer !== 'function'
  ) {
    throw new Error(
      'MapLayerRegistry requires a Leaflet layerGroup with addLayer() and removeLayer().',
    );
  }
}

function descriptorKey(descriptor: LayerDescriptor | null | undefined, index: number): string {
  if (!descriptor || descriptor.key == null || descriptor.key === '') {
    throw new Error(`MapLayerRegistry descriptor at index ${index} is missing a stable key.`);
  }
  return String(descriptor.key);
}

function validateDescriptors<TDescriptor extends LayerDescriptor>(
  descriptors: readonly TDescriptor[],
): { items: NormalizedDescriptor<TDescriptor>[]; keys: Set<string> } {
  if (!Array.isArray(descriptors)) {
    throw new Error('MapLayerRegistry.reconcile() expects an array of descriptors.');
  }

  const keys = new Set<string>();
  const items: NormalizedDescriptor<TDescriptor>[] = descriptors.map((descriptor, index) => {
    const key = descriptorKey(descriptor, index);
    if (
      !Object.prototype.hasOwnProperty.call(descriptor, 'renderSignature') ||
      descriptor.renderSignature == null ||
      descriptor.renderSignature === ''
    ) {
      throw new Error(`MapLayerRegistry descriptor for key "${key}" is missing renderSignature.`);
    }
    if (
      !Object.prototype.hasOwnProperty.call(descriptor, 'position') ||
      descriptor.position == null
    ) {
      throw new Error(`MapLayerRegistry descriptor for key "${key}" is missing position.`);
    }
    if (keys.has(key)) {
      throw new Error(`MapLayerRegistry received duplicate key "${key}".`);
    }
    keys.add(key);
    return { key, descriptor };
  });

  return { items, keys };
}

function hasSetLatLng(layer: L.Layer): layer is L.Layer & {
  setLatLng(latlng: L.LatLngExpression): unknown;
} {
  return typeof (layer as { setLatLng?: unknown }).setLatLng === 'function';
}

export function createMapLayerRegistry<
  TDescriptor extends LayerDescriptor = LayerDescriptor,
  TLayer extends L.Layer = L.Layer,
  TContext = unknown,
>(
  options: MapLayerRegistryOptions<TDescriptor, TLayer, TContext>,
): MapLayerRegistryInstance<TDescriptor, TLayer, TContext> {
  assertLayerGroup(options?.layerGroup);
  assertFunction(options?.create, 'create');

  const layerGroup = options.layerGroup;
  const entries = new Map<string, RegistryEntry<TDescriptor, TLayer>>();
  let destroyed = false;

  function assertActive(): void {
    if (destroyed) {
      throw new Error('MapLayerRegistry has been destroyed.');
    }
  }

  function createLayer(descriptor: TDescriptor, context: TContext | undefined): TLayer {
    const layer = options.create(descriptor, context);
    if (!layer) {
      throw new Error(
        `MapLayerRegistry create() did not return a layer for key "${String(descriptor.key)}".`,
      );
    }
    return layer;
  }

  function notifyRemoval(
    entry: RegistryEntry<TDescriptor, TLayer>,
    reason: string,
    context: TContext | undefined,
    replacement?: { layer: TLayer; descriptor: TDescriptor },
  ): void {
    if (typeof options.onRemove === 'function') {
      options.onRemove(entry.layer, entry.descriptor, {
        key: entry.key,
        reason,
        context,
        replacementLayer: replacement ? replacement.layer : null,
        replacementDescriptor: replacement ? replacement.descriptor : null,
      });
    }
  }

  function removeEntry(
    entry: RegistryEntry<TDescriptor, TLayer>,
    reason: string,
    context: TContext | undefined,
  ): void {
    let callbackError: unknown = null;
    try {
      notifyRemoval(entry, reason, context);
    } catch (error) {
      callbackError = error;
    }
    layerGroup.removeLayer(entry.layer);
    entries.delete(entry.key);
    if (callbackError) throw callbackError;
  }

  function reconcile(descriptors: readonly TDescriptor[], context?: TContext): ReconcileResult {
    assertActive();
    const next = validateDescriptors(descriptors);
    const result: ReconcileResult = {
      created: [],
      updated: [],
      replaced: [],
      removed: [],
      size: 0,
    };

    for (const item of next.items) {
      const current = entries.get(item.key);
      const descriptor = item.descriptor;

      if (!current) {
        const newLayer = createLayer(descriptor, context);
        layerGroup.addLayer(newLayer);
        entries.set(item.key, {
          key: item.key,
          layer: newLayer,
          descriptor,
        });
        result.created.push(item.key);
        continue;
      }

      if (current.descriptor.renderSignature !== descriptor.renderSignature) {
        // Create and add the replacement before disturbing the valid layer.
        // If creation fails, the current marker remains usable.
        const replacement = createLayer(descriptor, context);
        layerGroup.addLayer(replacement);
        let callbackError: unknown = null;
        try {
          notifyRemoval(current, 'replace', context, {
            layer: replacement,
            descriptor,
          });
        } catch (error) {
          callbackError = error;
        }
        layerGroup.removeLayer(current.layer);
        entries.set(item.key, {
          key: item.key,
          layer: replacement,
          descriptor,
        });
        result.replaced.push(item.key);
        if (callbackError) throw callbackError;
        continue;
      }

      if (typeof options.update === 'function') {
        options.update(current.layer, descriptor, current.descriptor, context);
      } else if (descriptor.position != null && hasSetLatLng(current.layer)) {
        const position = descriptor.position;
        const latLng: L.LatLngExpression = Array.isArray(position)
          ? [position[0], position[1]]
          : (position as L.LatLngExpression);
        current.layer.setLatLng(latLng);
      }
      current.descriptor = descriptor;
      result.updated.push(item.key);
    }

    for (const entry of Array.from(entries.values())) {
      if (!next.keys.has(entry.key)) {
        removeEntry(entry, 'remove', context);
        result.removed.push(entry.key);
      }
    }

    result.size = entries.size;
    return result;
  }

  function get(key: string | number): TLayer | null {
    return entries.get(String(key))?.layer ?? null;
  }

  function getDescriptor(key: string | number): TDescriptor | null {
    return entries.get(String(key))?.descriptor ?? null;
  }

  function has(key: string | number): boolean {
    return entries.has(String(key));
  }

  function clear(reason?: string, context?: TContext): string[] {
    if (destroyed) return [];
    const removed: string[] = [];
    let firstError: unknown = null;
    for (const entry of Array.from(entries.values())) {
      try {
        removeEntry(entry, reason || 'clear', context);
        removed.push(entry.key);
      } catch (error) {
        if (!firstError) firstError = error;
        if (!entries.has(entry.key)) removed.push(entry.key);
      }
    }
    if (firstError) throw firstError;
    return removed;
  }

  function destroy(): void {
    if (destroyed) return;
    try {
      clear('destroy');
    } finally {
      destroyed = true;
    }
  }

  return {
    reconcile,
    get,
    getDescriptor,
    has,
    size: () => entries.size,
    keys: () => Array.from(entries.keys()),
    clear,
    destroy,
  };
}

export const MapLayerRegistry = Object.freeze({
  create: createMapLayerRegistry,
});
