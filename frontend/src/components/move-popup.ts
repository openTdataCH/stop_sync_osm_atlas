/**
 * Draggable and horizontally resizable Leaflet popup with an SVG connection
 * line back to its source marker.
 */
import { AppConstants } from '../shared/constants';
import { getLeaflet, getOptionalLeaflet } from './map-shared';

export interface DraggablePopupOptions extends L.PopupOptions {
  minWidth?: number;
  resizeMargin?: number;
  widthPx?: number;
  stopPopupWidthPx?: number;
  stopPopupMapShare?: number;
  resizeMaxWidthPx?: number;
}

export interface DraggablePopupInstance extends L.Popup {
  setSource(layer: L.Layer): this;
  refreshLayout(): void;
  updateConnectionLine(): void;
  removeConnectionLine(): void;
}

type ResizeMode = 'e' | 'w' | null;

interface Point2D {
  x: number;
  y: number;
}

interface LeafletPopupInternals extends Omit<DraggablePopupInstance, '_map'> {
  options: DraggablePopupOptions;
  _map: L.Map | null;
  _container: HTMLElement | null;
  _contentNode: HTMLElement | null;
  _closeButton: HTMLElement | null;
  _source: L.Layer | null;
  _containerWidth: number;
  _containerLeft: number;
  _containerBottom: number;
  initialize(options?: DraggablePopupOptions, source?: L.Layer): void;
  _updateLayout(): void;
  _updatePosition(): void;
  _adjustPan(): void;
}

interface DraggablePopupInternal extends LeafletPopupInternals {
  _marker: L.Layer | null;
  _line: SVGLineElement | null;
  _lineLayer: SVGSVGElement | null;
  _isDragging: boolean;
  _isResizing: boolean;
  _resizeMode: ResizeMode;
  _startPos: Point2D;
  _startSize: { width: number };
  _dragOffset: Point2D | null;
  _startOffset: Point2D;
  _currentWidth: number | null;
  _resizedWidth: number | null;
  _maxContentWidth: number | null;
  _interactionsInitialized: boolean;
  _mapEventHandlersBound: boolean;
  _boundMapUpdate: (() => void) | null;
  _boundOnMouseDown: (e: Event) => void;
  _boundOnMouseMove: (e: Event) => void;
  _boundOnMouseUp: (e: Event) => void;
  _boundOnMouseHover: (e: Event) => void;
  _initTimer: ReturnType<typeof setTimeout> | null;
  _contentUpdateTimer: ReturnType<typeof setTimeout> | null;
  _clearTimers(): void;
  _onContentUpdate(): void;
  _panIntoView(): void;
  _bindMapEventHandlers(): void;
  _unbindMapEventHandlers(): void;
  _repositionCloseButton(): void;
  _applyDimensions(): void;
  _applyStopPopupWidth(): void;
  _calculateStopPopupWidth(): number;
  _calculateResizeMaxWidth(): number;
  _ensureDragHandleAtTop(): void;
  _initInteractions(): void;
  _removeInteractionListeners(): void;
  _onMouseDown(e: MouseEvent): void;
  _startDragging(e: MouseEvent): void;
  _startResizing(e: MouseEvent): void;
  _onMouseMove(e: MouseEvent): void;
  _onDragging(e: MouseEvent): void;
  _onResizing(e: MouseEvent): void;
  _onMouseUp(): void;
  _onMouseHover(e: MouseEvent): void;
  _getResizeMode(e: MouseEvent): ResizeMode;
  _updateCursor(mode?: ResizeMode): void;
  _syncLineLayerDimensions(svg: SVGSVGElement | null): void;
  _getOrCreateLineLayer(): SVGSVGElement | null;
  _createLine(): void;
  _updateLine(): void;
  _removeLine(): void;
  _getPopupTipPoint(): L.Point | null;
}

type DraggablePopupConstructor = new (
  options?: DraggablePopupOptions,
  source?: L.Layer,
) => DraggablePopupInternal;

interface LeafletPopupStatic {
  prototype: LeafletPopupInternals;
  extend(props: Record<string, unknown>): DraggablePopupConstructor;
}

// Stop popups get a fixed width; other popups keep Leaflet's sizing.
const STOP_CONTENT_SELECTOR = '.atlas-match, .osm-match, .gtfs-match, .popup-compare';
const DEFAULT_STOP_POPUP_MAP_SHARE = 0.6;
const DRAG_HANDLE_HTML =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="currentColor">' +
  '<path d="M10 9h4V6h3l-5-5-5 5h3v3zm-1 1H6V7l-5 5 5 5v-3h3v-4zm14 2l-5-5v3h-3v4h3v3l5-5zm-9 3h-4v3H7l5 5 5-5h-3v-3z"/>' +
  '</svg> Move';

const livePopups = new Set<DraggablePopupInternal>();
const popupsByContainer = new WeakMap<Element, DraggablePopupInternal>();
const connectionSvgByMap = new WeakMap<L.Map, SVGSVGElement>();
const popupClassByLeafletBase = new WeakMap<object, DraggablePopupConstructor>();

function hasGetLatLng(
  layer: L.Layer | null | undefined,
): layer is L.Layer & { getLatLng(): L.LatLng } {
  return layer != null && typeof (layer as { getLatLng?: unknown }).getLatLng === 'function';
}

function buildDraggablePopupClass(PopupBase: LeafletPopupStatic): DraggablePopupConstructor {
  const methods: Record<string, unknown> & ThisType<DraggablePopupInternal> = {
    options: {
      minWidth: AppConstants.POPUP.MIN_WIDTH,
      resizeMargin: AppConstants.POPUP.RESIZE_MARGIN,
      autoPan: false,
      closeOnClick: false,
      autoClose: false,
      className: 'customPopup permanent-popup',
      widthPx: AppConstants.POPUP.WIDTH_PX,
      // Share of the map width a stop popup may take; small maps raise it.
      stopPopupMapShare: DEFAULT_STOP_POPUP_MAP_SHARE,
      resizeMaxWidthPx: AppConstants.POPUP.RESIZE_MAX_WIDTH_PX,
    } satisfies DraggablePopupOptions,

    initialize(options?: DraggablePopupOptions, source?: L.Layer): void {
      getLeaflet().Util.setOptions(this, options);
      PopupBase.prototype.initialize.call(this, options, source);
      this._marker = null;
      this._line = null;
      this._lineLayer = null;
      this._isDragging = false;
      this._isResizing = false;
      this._resizeMode = null;
      this._startPos = { x: 0, y: 0 };
      this._startSize = { width: 0 };
      // Where the user dragged the popup, relative to where Leaflet puts it.
      this._dragOffset = null;
      this._startOffset = { x: 0, y: 0 };
      this._currentWidth = null;
      this._resizedWidth = null;
      this._maxContentWidth = null;
      this._interactionsInitialized = false;
      this._mapEventHandlersBound = false;
      this._boundMapUpdate = null;
      this._initTimer = null;
      this._contentUpdateTimer = null;

      // Bind DOM handlers once per instance to avoid stacking on close + reopen.
      this._boundOnMouseDown = (event: Event): void => {
        this._onMouseDown(event as MouseEvent);
      };
      this._boundOnMouseMove = (event: Event): void => {
        this._onMouseMove(event as MouseEvent);
      };
      this._boundOnMouseUp = (): void => {
        this._onMouseUp();
      };
      this._boundOnMouseHover = (event: Event): void => {
        this._onMouseHover(event as MouseEvent);
      };
    },

    _clearTimers(): void {
      if (this._initTimer !== null) {
        clearTimeout(this._initTimer);
        this._initTimer = null;
      }
      if (this._contentUpdateTimer !== null) {
        clearTimeout(this._contentUpdateTimer);
        this._contentUpdateTimer = null;
      }
    },

    onAdd(map: L.Map): DraggablePopupInternal {
      this._clearTimers();
      // Leaflet rewrites the content on every update, which drops the drag
      // handle; _onContentUpdate puts it back. onRemove unsubscribes, so
      // subscribe on each add: a closed popup opens again from its marker.
      this.on('contentupdate', this._onContentUpdate, this);
      PopupBase.prototype.onAdd.call(this, map);
      this._marker = this._source;
      livePopups.add(this);
      if (this._container) {
        popupsByContainer.set(this._container, this);
      }
      this._applyDimensions();
      this._initTimer = setTimeout(() => {
        this._initTimer = null;
        if (!this._map || !this._container) return;
        this._initInteractions();
        this._createLine();
        this._bindMapEventHandlers();
        this._ensureDragHandleAtTop();
        this._repositionCloseButton();
        // Leaflet panned for the size before the bubble layout above.
        this._panIntoView();
      }, 100);
      return this;
    },

    onRemove(map: L.Map): DraggablePopupInternal {
      this._clearTimers();
      this.off('contentupdate', this._onContentUpdate, this);
      this.removeConnectionLine();
      this._unbindMapEventHandlers();
      this._removeInteractionListeners();
      livePopups.delete(this);
      if (this._container && popupsByContainer.get(this._container) === this) {
        popupsByContainer.delete(this._container);
      }
      PopupBase.prototype.onRemove.call(this, map);
      return this;
    },

    // Moves the popup to another marker of the same stop, such as the one
    // drawn when the zoom changes the marker's kind. Leaflet's openPopup()
    // would rebuild the content; this keeps the view, width and drag offset.
    setSource(layer: L.Layer): DraggablePopupInternal {
      this._source = layer;
      this._marker = layer;
      if (hasGetLatLng(layer)) {
        this.setLatLng(layer.getLatLng());
      }
      this.updateConnectionLine();
      return this;
    },

    _onContentUpdate(): void {
      if (this._contentUpdateTimer !== null) {
        clearTimeout(this._contentUpdateTimer);
      }
      this._contentUpdateTimer = setTimeout(() => {
        this._contentUpdateTimer = null;
        if (this._container) {
          this._initInteractions();
          this._ensureDragHandleAtTop();
          this.refreshLayout();
        }
      }, 10);
    },

    // Lays the popup out again after its content changed in place (See Matches).
    refreshLayout(): void {
      if (!this._map || !this._container) return;
      this._updateLayout();
      this._updatePosition();
      this._panIntoView();
    },

    // Popups that pan into view (route maps) follow their own resizes.
    // Leaflet pans by the width it measured, before the bubble layout.
    _panIntoView(): void {
      if (!this._map || !this._container || !this.options.autoPan) return;
      this._containerWidth = this._container.offsetWidth;
      this._adjustPan();
    },

    _bindMapEventHandlers(): void {
      if (!this._map || this._mapEventHandlersBound) return;
      this._boundMapUpdate = (): void => {
        this.updateConnectionLine();
      };
      this._map.on('move zoom resize', this._boundMapUpdate);
      this._mapEventHandlersBound = true;
    },

    _unbindMapEventHandlers(): void {
      if (!this._map || !this._mapEventHandlersBound || !this._boundMapUpdate) return;
      this._map.off('move zoom resize', this._boundMapUpdate);
      this._boundMapUpdate = null;
      this._mapEventHandlersBound = false;
    },

    _repositionCloseButton(): void {
      if (!this._container) return;
      const closeButton = this._container.querySelector('.leaflet-popup-close-button');
      if (closeButton) {
        const contentWrapper = this._container.querySelector('.leaflet-popup-content-wrapper');
        if (contentWrapper && closeButton.parentNode !== contentWrapper) {
          contentWrapper.appendChild(closeButton);
        }
      }
    },

    _applyDimensions(): void {
      if (!this._container) return;
      const contentNode = this._contentNode;
      if (!contentNode) return;
      if (this._currentWidth !== null) {
        contentNode.style.width = `${this._currentWidth}px`;
      }
      contentNode.style.height = 'auto';
      contentNode.style.overflow = 'auto';
      // Leaflet's maxHeight sets a fixed height, which 'auto' above undoes.
      if (this.options.maxHeight) {
        contentNode.style.maxHeight = `${this.options.maxHeight}px`;
      }
    },

    _applyStopPopupWidth(): void {
      if (!this._map || !this._contentNode) return;
      if (!this._contentNode.querySelector(STOP_CONTENT_SELECTOR)) return;
      this._currentWidth = this._resizedWidth ?? this._calculateStopPopupWidth();
      this._applyDimensions();
    },

    // One fixed width for every stop popup and both of its views, so ATLAS and
    // OSM popups match and See Matches never changes the width. Small maps narrow it.
    _calculateStopPopupWidth(): number {
      const width =
        this.options.stopPopupWidthPx ?? this.options.widthPx ?? AppConstants.POPUP.WIDTH_PX;
      const minWidth = this.options.minWidth ?? AppConstants.POPUP.MIN_WIDTH;
      if (!this._map) return width;
      const share = this.options.stopPopupMapShare ?? DEFAULT_STOP_POPUP_MAP_SHARE;
      const mapCap = Math.floor(this._map.getSize().x * share);
      return Math.max(minWidth, Math.min(width, mapCap));
    },

    _calculateResizeMaxWidth(): number {
      const minWidth = this.options.minWidth ?? AppConstants.POPUP.MIN_WIDTH;
      const configuredMax =
        this.options.resizeMaxWidthPx ?? AppConstants.POPUP.RESIZE_MAX_WIDTH_PX;
      const viewportWidth = this._map ? this._map.getSize().x : configuredMax;
      const viewportCap = Math.max(minWidth, Math.floor(viewportWidth * 0.95));
      return Math.max(minWidth, Math.min(configuredMax, viewportCap));
    },

    _ensureDragHandleAtTop(): void {
      if (!this._container || !this._contentNode || !this._interactionsInitialized) return;
      const dragHandle = this._contentNode.querySelector('.popup-drag-handle');
      if (!dragHandle) return;
      const firstChild = this._contentNode.firstChild;
      if (firstChild !== dragHandle && this._contentNode.contains(dragHandle)) {
        this._contentNode.insertBefore(dragHandle, firstChild);
      }
    },

    _initInteractions(): void {
      if (!this._container || !this._contentNode) return;
      const leaflet = getLeaflet();
      const container = this._container;
      let dragHandle = this._contentNode.querySelector<HTMLElement>('.popup-drag-handle');
      if (!dragHandle) {
        dragHandle = leaflet.DomUtil.create('div', 'popup-drag-handle', this._contentNode);
        dragHandle.innerHTML = DRAG_HANDLE_HTML;
      }
      if (this._contentNode.firstChild !== dragHandle) {
        this._contentNode.insertBefore(dragHandle, this._contentNode.firstChild);
      }
      if (!this._interactionsInitialized) {
        leaflet.DomEvent.on(container, 'mousedown', this._boundOnMouseDown);
        leaflet.DomEvent.on(container, 'mousemove', this._boundOnMouseHover);
        this._interactionsInitialized = true;
      }
      popupsByContainer.set(container, this);
    },

    _removeInteractionListeners(): void {
      const leaflet = getLeaflet();
      if (this._container) {
        leaflet.DomEvent.off(this._container, 'mousedown', this._boundOnMouseDown);
        leaflet.DomEvent.off(this._container, 'mousemove', this._boundOnMouseHover);
        leaflet.DomUtil.removeClass(this._container, 'leaflet-popup-dragging');
        leaflet.DomUtil.removeClass(this._container, 'leaflet-popup-resizing');
      }
      leaflet.DomEvent.off(document as unknown as HTMLElement, 'mousemove', this._boundOnMouseMove);
      leaflet.DomEvent.off(document as unknown as HTMLElement, 'mouseup', this._boundOnMouseUp);
      this._isDragging = false;
      this._isResizing = false;
      this._resizeMode = null;
      this._maxContentWidth = null;
      this._interactionsInitialized = false;
    },

    _onMouseDown(e: MouseEvent): void {
      const target = e.target;
      if (this._closeButton && target instanceof Node && this._closeButton.contains(target)) {
        return;
      }
      if (this._isDragging || this._isResizing || !this._container) return;
      const leaflet = getLeaflet();
      const dragHandle = this._container.querySelector('.popup-drag-handle');
      if (dragHandle && target instanceof Node && dragHandle.contains(target)) {
        leaflet.DomEvent.stopPropagation(e);
        leaflet.DomEvent.preventDefault(e);
        this._startDragging(e);
      } else {
        this._resizeMode = this._getResizeMode(e);
        if (this._resizeMode) {
          leaflet.DomEvent.stopPropagation(e);
          leaflet.DomEvent.preventDefault(e);
          this._startResizing(e);
        }
      }
    },

    _startDragging(e: MouseEvent): void {
      if (!this._container) return;
      const leaflet = getLeaflet();
      this._isDragging = true;
      this._startPos = { x: e.clientX, y: e.clientY };
      this._startOffset = { ...(this._dragOffset ?? { x: 0, y: 0 }) };
      leaflet.DomUtil.addClass(this._container, 'leaflet-popup-dragging');
      leaflet.DomEvent.on(document as unknown as HTMLElement, 'mousemove', this._boundOnMouseMove);
      leaflet.DomEvent.on(document as unknown as HTMLElement, 'mouseup', this._boundOnMouseUp);
    },

    _startResizing(e: MouseEvent): void {
      const contentNode = this._contentNode;
      if (!this._container || !contentNode) {
        this._isResizing = false;
        this._resizeMode = null;
        return;
      }
      const leaflet = getLeaflet();
      this._isResizing = true;
      this._startPos = { x: e.clientX, y: e.clientY };
      this._startSize = { width: contentNode.offsetWidth };
      this._startOffset = { ...(this._dragOffset ?? { x: 0, y: 0 }) };
      this._maxContentWidth = this._calculateResizeMaxWidth();

      const minWidth = this.options.minWidth ?? AppConstants.POPUP.MIN_WIDTH;
      if (this._maxContentWidth >= minWidth) {
        leaflet.DomUtil.addClass(this._container, 'leaflet-popup-resizing');
        leaflet.DomEvent.on(document as unknown as HTMLElement, 'mousemove', this._boundOnMouseMove);
        leaflet.DomEvent.on(document as unknown as HTMLElement, 'mouseup', this._boundOnMouseUp);
      } else {
        this._isResizing = false;
        this._resizeMode = null;
      }
    },

    _onMouseMove(e: MouseEvent): void {
      if (this._isDragging) {
        this._onDragging(e);
      } else if (this._isResizing) {
        this._onResizing(e);
      }
    },

    _onDragging(e: MouseEvent): void {
      const dx = e.clientX - this._startPos.x;
      const dy = e.clientY - this._startPos.y;
      this._dragOffset = { x: this._startOffset.x + dx, y: this._startOffset.y + dy };
      this._updatePosition();
    },

    _onResizing(e: MouseEvent): void {
      const contentNode = this._contentNode;
      if (!contentNode || !this._resizeMode) return;
      const dx = e.clientX - this._startPos.x;
      let newWidth =
        this._resizeMode === 'e' ? this._startSize.width + dx : this._startSize.width - dx;

      if (this._maxContentWidth !== null && newWidth > this._maxContentWidth) {
        newWidth = this._maxContentWidth;
      }
      const minWidth = this.options.minWidth ?? AppConstants.POPUP.MIN_WIDTH;
      if (newWidth < minWidth) {
        newWidth = minWidth;
      }

      contentNode.style.width = `${newWidth}px`;
      contentNode.style.overflow = 'auto';

      // Leaflet centres the popup; shift it so the edge opposite the handle stays put.
      const shift = (newWidth - this._startSize.width) / 2;
      const x = this._startOffset.x + (this._resizeMode === 'w' ? -shift : shift);
      this._dragOffset = { x, y: this._startOffset.y };
      this._updatePosition();
    },

    _onMouseUp(): void {
      const leaflet = getLeaflet();
      if (this._isDragging) {
        if (this._container) {
          leaflet.DomUtil.removeClass(this._container, 'leaflet-popup-dragging');
        }
        this._isDragging = false;
      } else if (this._isResizing) {
        if (this._container) {
          leaflet.DomUtil.removeClass(this._container, 'leaflet-popup-resizing');
        }
        this._isResizing = false;
        this._resizeMode = null;
        if (this._contentNode) {
          this._currentWidth = this._resizedWidth = this._contentNode.offsetWidth;
          this._contentNode.style.width = `${this._currentWidth}px`;
        }
        this._maxContentWidth = null;
      }
      leaflet.DomEvent.off(document as unknown as HTMLElement, 'mousemove', this._boundOnMouseMove);
      leaflet.DomEvent.off(document as unknown as HTMLElement, 'mouseup', this._boundOnMouseUp);
      this.updateConnectionLine();
      this._updateCursor();
    },

    _onMouseHover(e: MouseEvent): void {
      if (this._isDragging || this._isResizing) return;
      this._updateCursor(this._getResizeMode(e));
    },

    _getResizeMode(e: MouseEvent): ResizeMode {
      const container = this._container;
      const contentNode = this._contentNode;
      const dragHandle = container?.querySelector('.popup-drag-handle') ?? null;
      const target = e.target;
      if (
        !container ||
        !contentNode ||
        !dragHandle ||
        (target instanceof Node && (target === dragHandle || dragHandle.contains(target)))
      ) {
        return null;
      }

      // Horizontal-only resize to keep popup height stable.
      const outerRect = container.getBoundingClientRect();
      const margin = this.options.resizeMargin ?? AppConstants.POPUP.RESIZE_MARGIN;
      const x = e.clientX;
      if (x >= outerRect.left && x <= outerRect.left + margin) return 'w';
      if (x <= outerRect.right && x >= outerRect.right - margin) return 'e';
      return null;
    },

    _updateCursor(mode?: ResizeMode): void {
      const container = this._container;
      if (!container) return;
      const cursor = mode === 'e' || mode === 'w' ? 'ew-resize' : 'auto';
      if (container.style.cursor !== cursor) {
        container.style.cursor = cursor;
      }
      const dragHandle = container.querySelector<HTMLElement>('.popup-drag-handle');
      if (dragHandle) {
        dragHandle.style.cursor = this._isDragging ? 'grabbing' : 'grab';
      }
    },

    _syncLineLayerDimensions(svg: SVGSVGElement | null): void {
      if (!svg || !this._map) return;
      const mapSize = this._map.getSize();
      svg.setAttribute('width', String(mapSize.x));
      svg.setAttribute('height', String(mapSize.y));
      svg.setAttribute('viewBox', `0 0 ${mapSize.x} ${mapSize.y}`);
      svg.setAttribute('preserveAspectRatio', 'none');
    },

    _getOrCreateLineLayer(): SVGSVGElement | null {
      if (!this._map) return null;
      const cached = connectionSvgByMap.get(this._map);
      if (cached && cached.isConnected) {
        this._lineLayer = cached;
        this._syncLineLayerDimensions(cached);
        return cached;
      }

      const mapContainer = this._map.getContainer();
      let svg = mapContainer.querySelector<SVGSVGElement>('.popup-connection-layer');
      if (!svg) {
        svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'popup-connection-layer');
        mapContainer.appendChild(svg);
      }

      this._syncLineLayerDimensions(svg);
      connectionSvgByMap.set(this._map, svg);
      this._lineLayer = svg;
      return svg;
    },

    _createLine(): void {
      if (!this._map || !this._marker) return;
      const svg = this._getOrCreateLineLayer();
      if (!svg) return;

      this._line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      this._line.setAttribute('class', 'popup-connection-line');
      svg.appendChild(this._line);
      this.updateConnectionLine();
    },

    updateConnectionLine(): void {
      this._updateLine();
    },

    _updateLine(): void {
      if (!this._line || !this._marker || !this._map || !this._container) return;
      if (!hasGetLatLng(this._marker)) return;
      this._syncLineLayerDimensions(this._lineLayer);
      const markerPoint = this._map.latLngToContainerPoint(this._marker.getLatLng());
      const popupTipPoint = this._getPopupTipPoint();
      if (!popupTipPoint) return;

      this._line.setAttribute('x1', String(markerPoint.x));
      this._line.setAttribute('y1', String(markerPoint.y));
      this._line.setAttribute('x2', String(popupTipPoint.x));
      this._line.setAttribute('y2', String(popupTipPoint.y));
    },

    _getPopupTipPoint(): L.Point | null {
      if (!this._container || !this._map) return null;
      const leaflet = getLeaflet();
      const popupRect = this._container.getBoundingClientRect();
      const mapRect = this._map.getContainer().getBoundingClientRect();
      const tipContainer = this._container.querySelector('.leaflet-popup-tip-container');
      if (tipContainer) {
        const tipRect = tipContainer.getBoundingClientRect();
        return leaflet.point(
          tipRect.left + tipRect.width / 2 - mapRect.left,
          tipRect.bottom - mapRect.top,
        );
      }
      return leaflet.point(
        popupRect.left + popupRect.width / 2 - mapRect.left,
        popupRect.bottom - mapRect.top,
      );
    },

    removeConnectionLine(): void {
      this._removeLine();
    },

    _removeLine(): void {
      if (this._line) {
        try {
          if (this._line.parentNode) {
            this._line.parentNode.removeChild(this._line);
          }
        } catch {
          // Ignore DOM detach errors during teardown.
        }
        this._line = null;
      }
    },

    _updatePosition(): void {
      if (!this._map || !this._container) return;
      // Leaflet centres the popup on the width it last measured; use the current one.
      this._containerWidth = this._container.offsetWidth;
      PopupBase.prototype._updatePosition.call(this);
      if (this._dragOffset) {
        this._container.style.left = `${this._containerLeft + this._dragOffset.x}px`;
        this._container.style.bottom = `${this._containerBottom - this._dragOffset.y}px`;
      }
      this.updateConnectionLine();
      this._ensureDragHandleAtTop();
      this._repositionCloseButton();
    },

    // Leaflet sizes the popup to its content first; the fixed width then replaces
    // that in the same frame, so the popup never shows at Leaflet's width.
    _updateLayout(): void {
      PopupBase.prototype._updateLayout.call(this);
      this._applyStopPopupWidth();
      if (this._container) {
        this._containerWidth = this._container.offsetWidth;
      }
    },
  };

  return PopupBase.extend(methods);
}

function getDraggablePopupClass(): DraggablePopupConstructor {
  const leaflet = getOptionalLeaflet();
  const PopupBase = leaflet?.Popup as unknown as LeafletPopupStatic | undefined;
  if (!PopupBase || typeof PopupBase.extend !== 'function') {
    throw new Error('DraggablePopup requires Leaflet L.Popup.extend().');
  }
  const cached = popupClassByLeafletBase.get(PopupBase);
  if (cached) return cached;
  const ctor = buildDraggablePopupClass(PopupBase);
  popupClassByLeafletBase.set(PopupBase, ctor);
  return ctor;
}

export function createDraggablePopup(options?: DraggablePopupOptions): DraggablePopupInstance {
  const DraggablePopupClass = getDraggablePopupClass();
  return new DraggablePopupClass(options) as unknown as DraggablePopupInstance;
}

export function refreshPopupLayoutForElement(popupEl: Element | null | undefined): void {
  if (!popupEl) return;
  const direct = popupsByContainer.get(popupEl);
  if (direct) {
    direct.refreshLayout();
    return;
  }
  const container = typeof popupEl.closest === 'function' ? popupEl.closest('.leaflet-popup') : null;
  if (container) {
    popupsByContainer.get(container)?.refreshLayout();
  }
}

function updateAllPopupLines(map?: L.Map | null): void {
  for (const popup of livePopups) {
    if (!map || popup._map === map) {
      popup.updateConnectionLine();
    }
  }
}

export const PopupLines: Readonly<{ updateAll(map?: L.Map | null): void }> = Object.freeze({
  updateAll: updateAllPopupLines,
});
