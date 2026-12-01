const loadBrowserScript = require('./load-browser-script');
const path = require('path');

const SCRIPT_PATH = path.join(__dirname, '../../static/js/pages/main.js');

function createLayerGroup() {
    return {
        addLayer: jest.fn(),
        removeLayer: jest.fn(),
        clearLayers: jest.fn(),
        getLayers: jest.fn(() => []),
        addTo: jest.fn().mockReturnThis()
    };
}

describe('Index map adapter', () => {
    let map;
    let mapCore;
    let markerRegistry;
    let popupController;
    let viewportController;
    let viewportOptions;
    let mapCoreOptions;
    let currentZoom;
    let activeFilterCount;

    beforeAll(() => {
        document.body.innerHTML = '<div id="map"></div><div id="zoomBannerInfo" class="d-none"></div>';
        delete window.map;

        currentZoom = 17;
        activeFilterCount = 0;
        const bounds = {
            pad: jest.fn(function () { return this; }),
            contains: jest.fn(() => true),
            getSouth: () => 46,
            getNorth: () => 47,
            getWest: () => 7,
            getEast: () => 8
        };
        map = {
            on: jest.fn(),
            off: jest.fn(),
            getContainer: () => document.getElementById('map'),
            getZoom: jest.fn(() => currentZoom),
            getBounds: jest.fn(() => bounds),
            setView: jest.fn(),
            panBy: jest.fn(),
            getSize: jest.fn(() => ({ x: 1200, y: 800 })),
            removeLayer: jest.fn(),
            invalidateSize: jest.fn()
        };
        mapCore = {
            map,
            baseLayers: { OpenStreetMap: {} },
            destroy: jest.fn()
        };
        markerRegistry = {
            reconcile: jest.fn(),
            has: jest.fn(() => false),
            get: jest.fn(() => null),
            clear: jest.fn(),
            destroy: jest.fn()
        };
        popupController = {
            attach: jest.fn(),
            has: jest.fn(() => true),
            open: jest.fn(),
            detach: jest.fn(),
            invalidate: jest.fn(),
            destroy: jest.fn()
        };
        viewportController = {
            reload: jest.fn(() => Promise.resolve({ status: 'loaded' })),
            invalidate: jest.fn(),
            pause: jest.fn(() => jest.fn()),
            destroy: jest.fn()
        };

        window.L = global.L = {
            layerGroup: jest.fn(createLayerGroup),
            polyline: jest.fn(() => ({}))
        };
        window.AppConstants = global.AppConstants = {
            MAP: {
                ZOOM_MARKER_THRESHOLD: 13,
                ZOOM_LINE_THRESHOLD: 13,
                LABEL_ICON_MIN_ZOOM: 18,
                ADDITIONAL_BANNER_ZOOM_LEVELS: 2,
                DEFAULT_CENTER: [47.3769, 8.5417],
                DEFAULT_ZOOM: 14,
                MIN_ZOOM: 8,
                MAX_ZOOM: 20,
                MAX_NATIVE_ZOOM: 19,
                MAX_BOUNDS: [[45.5, 5.5], [48, 11]],
                MAX_BOUNDS_VISCOSITY: 1
            },
            DATA_LOADING: {
                GENERAL_LIMIT: 1800,
                VIEW_DEBOUNCE_MS: 150
            },
            COLORS: {}
        };
        window.activeFilters = global.activeFilters = {
            stopType: [],
            matchMethods: [],
            station: [],
            stationTypes: [],
            routeDirections: [],
            transportTypes: [],
            osmEntityTypes: [],
            atlasOperators: [],
            osmOperators: [],
            osmGroups: [],
            showDuplicatesOnly: false,
            topN: null
        };
        window.getActiveFilterCount = jest.fn(() => activeFilterCount);
        require('./load-map-components')();
        window.MapRenderer = { ...window.MapRenderer, renderEntities: jest.fn(() => []) };
        window.PopupRenderer = global.PopupRenderer = {
            generatePopupHtml: jest.fn(() => 'popup'),
            generateSingleAtlasBubbleHtml: jest.fn(() => 'atlas popup'),
            generateSingleOsmBubbleHtml: jest.fn(() => 'osm popup')
        };
        window.LineRenderer = global.LineRenderer = {
            clearLines: jest.fn(),
            drawRelationships: jest.fn()
        };
        window.MapComponents = {
            MapCore: {
                create: jest.fn(options => {
                    mapCoreOptions = options;
                    return mapCore;
                })
            },
            MapLayerRegistry: { create: jest.fn(() => markerRegistry) },
            MapPopupController: { create: jest.fn(() => popupController) },
            MapViewportLoader: {
                create: jest.fn(options => {
                    viewportOptions = options;
                    return viewportController;
                })
            }
        };
        window.HeaderSummary = { bind: jest.fn() };
        window.MobileFilters = { bind: jest.fn() };
        window.MapLegend = { add: jest.fn() };

        loadBrowserScript(path.join(__dirname, '../../static/js/shared/permalinks.js'));
        loadBrowserScript(SCRIPT_PATH);
        window.IndexMapPage.init();
    });

    afterAll(() => {
        window.IndexMapPage.destroy();
    });

    test('initializes MapCore with the Index map contract without publishing window.map', () => {
        expect(mapCoreOptions).toEqual(expect.objectContaining({
            container: 'map',
            view: {
                center: [47.3769, 8.5417],
                zoom: 14
            },
            mapOptions: expect.objectContaining({
                minZoom: 8,
                maxZoom: 20,
                zoomControl: false
            }),
            defaultBaseLayer: 'OpenStreetMap',
            popupBehavior: true,
            controls: {
                zoom: { position: 'bottomleft' },
                layers: { position: 'bottomleft' }
            }
        }));
        expect(window.map).toBeUndefined();
    });

    test('builds filter-aware identities without tying uncapped cache entries to an exact zoom', () => {
        currentZoom = 17;
        const first = window.IndexMapPage.getViewportPolicy(17);
        const second = window.IndexMapPage.getViewportPolicy(18);
        expect(first.identity).toBe(second.identity);

        activeFilters.osmOperators = ['TL'];
        activeFilterCount = 1;
        const filtered = window.IndexMapPage.getViewportPolicy(18);
        expect(filtered.identity).not.toBe(second.identity);
        expect(filtered.identity).toContain('osm_operator=TL');
        activeFilters.osmOperators = [];
        activeFilterCount = 0;
    });

    test('reconciles stable marker keys on cache hits and changes representation at the icon threshold', () => {
        const payload = [{
            id: 'atlas-id',
            sloid: 'ch:1:sloid:1',
            has_atlas_duplicate: true,
            stop_type: 'atlas_unmatched',
            lat: 46.5,
            lon: 7.5
        }];

        viewportOptions.onData(payload, { zoom: 17, cacheHit: false, reason: 'load' });
        viewportOptions.onData(payload, { zoom: 18, cacheHit: true, reason: 'zoomend' });

        const firstDescriptors = markerRegistry.reconcile.mock.calls[0][0];
        const secondDescriptors = markerRegistry.reconcile.mock.calls[1][0];
        expect(firstDescriptors[0].key).toBe('atlas:ch:1:sloid:1');
        expect(secondDescriptors[0].key).toBe(firstDescriptors[0].key);
        expect(secondDescriptors[0].renderSignature).not.toBe(firstDescriptors[0].renderSignature);
        expect(LineRenderer.drawRelationships).toHaveBeenCalledTimes(2);
    });

    test('reuses a contained uncapped result across zoom-in but never a capped one', () => {
        const requestBounds = { contains: jest.fn(() => true) };
        const context = { zoom: 18, bounds: map.getBounds() };
        const uncapped = {
            zoom: 17,
            requestBounds,
            data: { stops: [], meta: { has_more: false } }
        };
        const capped = {
            zoom: 17,
            requestBounds,
            data: { stops: [], meta: { has_more: true } }
        };

        expect(viewportOptions.shouldReuse(uncapped, context)).toBe(true);
        expect(viewportOptions.shouldReuse(capped, context)).toBe(false);
    });

    test('passes the loader AbortSignal to native fetch and serializes the viewport', async () => {
        const signal = { test: 'signal' };
        window.fetch = global.fetch = jest.fn(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve([])
        }));
        const requestBounds = map.getBounds();

        await viewportOptions.load({ zoom: 18, requestBounds, signal });

        expect(fetch).toHaveBeenCalledWith(
            expect.stringContaining('/api/data?'),
            expect.objectContaining({ signal })
        );
        const url = fetch.mock.calls[0][0];
        expect(url).toContain('min_lat=46');
        expect(url).toContain('max_lon=8');
        expect(url).not.toContain('zoom=');
    });

    describe('a stop opened by search, a link or Random stop', () => {
        const KEY = 'atlas:ch:1:sloid:9';
        const stop = { id: 9, sloid: 'ch:1:sloid:9', stop_type: 'matched', atlas_lat: 46.5, atlas_lon: 7.5,
            osm_node_id: '90', osm_lat: 46.5001, osm_lon: 7.5001 };
        const flushPromises = () => new Promise(resolve => setTimeout(resolve, 0));

        beforeAll(() => {
            window.MapRenderer.createPopupWithOptions = jest.fn(() => ({ setLatLng() { return this; } }));
        });

        beforeEach(() => {
            window.MapRenderer.renderEntities.mockClear();
            popupController.open.mockClear();
            map.removeLayer.mockClear();
        });

        afterEach(() => {
            markerRegistry.has.mockImplementation(() => false);
            markerRegistry.get.mockImplementation(() => null);
        });

        test('opens its popup on the marker the map draws for it, with no second marker', async () => {
            const mapMarker = { isPopupOpen: () => false };
            markerRegistry.has.mockImplementation(key => key === KEY);
            markerRegistry.get.mockImplementation(key => (key === KEY ? mapMarker : null));

            window.centerMapAndOpenPopup(stop, 46.5, 7.5, 'atlas');
            await flushPromises();

            expect(popupController.open).toHaveBeenCalledWith(mapMarker);
            expect(window.MapRenderer.renderEntities).not.toHaveBeenCalled();
        });

        test('gets a marker of its own while the map draws none, until the map draws one', async () => {
            const ownMarker = { bindPopup: jest.fn(), openPopup: jest.fn(), isPopupOpen: jest.fn(() => true) };
            let ownLayer = null;
            window.MapRenderer.renderEntities.mockImplementationOnce((entities, layer, options) => {
                ownLayer = layer;
                layer.getLayers.mockReturnValue([ownMarker]);
                options.bindPopup(ownMarker);
                return [ownMarker];
            });

            window.centerMapAndOpenPopup(stop, 46.5, 7.5, 'atlas');
            await flushPromises();

            expect(window.MapRenderer.renderEntities).toHaveBeenCalledTimes(1);
            expect(window.MapRenderer.renderEntities.mock.calls[0][0].map(entity => entity.key)).toEqual([KEY]);
            expect(ownMarker.openPopup).toHaveBeenCalled();
            expect(popupController.open).not.toHaveBeenCalled();

            // Filters changed: the map now draws the stop itself.
            const mapMarker = { isPopupOpen: () => false };
            markerRegistry.has.mockImplementation(key => key === KEY);
            markerRegistry.get.mockImplementation(key => (key === KEY ? mapMarker : null));
            viewportOptions.onData([stop], { zoom: 17, cacheHit: false, reason: 'load' });

            expect(map.removeLayer).toHaveBeenCalledWith(ownLayer);
            expect(popupController.open).toHaveBeenCalledWith(mapMarker);
            expect(window.MapRenderer.renderEntities).toHaveBeenCalledTimes(1);
        });
    });

    test('aborts Top N work and rejects a late response after leaving Top N mode', async () => {
        let respond;
        let signal;
        window.fetch = global.fetch = jest.fn((_url, init) => {
            signal = init.signal;
            return new Promise(resolve => { respond = resolve; });
        });
        activeFilters.topN = 10;
        activeFilters.stopType = ['matched'];

        window.loadTopNMatches();
        expect(fetch.mock.calls[0][0]).toMatch(/^\/api\/top_matches\?/);
        activeFilters.topN = null;
        window.loadDataForViewport();
        expect(signal.aborted).toBe(true);
        respond({ ok: true, json: () => Promise.resolve([{
            id: 'late',
            sloid: 'late-sloid',
            osm_node_id: 'late-osm',
            stop_type: 'matched',
            atlas_lat: 46.5,
            atlas_lon: 7.5,
            osm_lat: 46.6,
            osm_lon: 7.6
        }]) });
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(window.MapRenderer.renderEntities).not.toHaveBeenCalled();
        activeFilters.stopType = [];
    });

    test('loads the Top N overlay for a matching-rule sub-filter, with the banner filters', () => {
        window.fetch = global.fetch = jest.fn(() => new Promise(() => {}));
        activeFilters.topN = 50;
        activeFilters.stopType = [];
        activeFilters.matchMethods = ['name'];
        activeFilters.osmEntityTypes = ['node'];

        window.loadTopNMatches();

        expect(fetch).toHaveBeenCalledTimes(1);
        const query = new URLSearchParams(fetch.mock.calls[0][0].split('?')[1]);
        expect(query.get('limit')).toBe('50');
        expect(query.get('match_method')).toBe('name');
        expect(query.get('osm_entity_types')).toBe('node');
        activeFilters.topN = null;
        activeFilters.matchMethods = [];
        activeFilters.osmEntityTypes = [];
        window.loadDataForViewport();
    });

    test('renders both OSM and ATLAS icons in the header summary stats', async () => {
        const summary = document.createElement('div');
        summary.id = 'headerSummaryInfo';
        const stats = document.createElement('div');
        stats.id = 'headerSummaryStats';
        summary.appendChild(stats);
        document.body.appendChild(summary);
        window.fetch = global.fetch = jest.fn(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({
                total_osm_stops: 49474,
                matched_osm_stops: 41855,
                total_atlas_stops: 55169,
                matched_atlas_stops: 49266
            })
        }));

        try {
            window.updateHeaderSummary();
            await new Promise(resolve => setTimeout(resolve, 0));

            const icons = Array.from(stats.querySelectorAll('img.header-summary__stat-icon'))
                .map(img => img.getAttribute('src'));
            expect(icons).toEqual(['/static/osm.svg', '/static/atlas.svg']);
            expect(stats.textContent).toContain('49,474 OSM stops');
            expect(stats.textContent).toContain('55,169 ATLAS stops');
        } finally {
            summary.remove();
        }
    });
});
