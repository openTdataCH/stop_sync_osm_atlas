/**
 * Jest Test Setup (TypeScript ES modules — no window.eval() or script loaders).
 *
 * Sets up lightweight Leaflet and DOM defaults before each test suite.
 */

type MockFn = jest.Mock;

interface LeafletLayerStub {
  addTo: MockFn;
  remove: MockFn;
  getBounds?: MockFn;
  setStyle?: MockFn;
  bindPopup?: MockFn;
  on?: MockFn;
  off?: MockFn;
  setIcon?: MockFn;
  setLatLng?: MockFn;
  clearLayers?: MockFn;
  addLayer?: MockFn;
  removeLayer?: MockFn;
  eachLayer?: MockFn;
}

const createLayerStub = (): LeafletLayerStub => ({
  addTo: jest.fn().mockReturnThis(),
  remove: jest.fn(),
  getBounds: jest.fn(),
  setStyle: jest.fn(),
  bindPopup: jest.fn().mockReturnThis(),
  on: jest.fn().mockReturnThis(),
  off: jest.fn().mockReturnThis(),
  setIcon: jest.fn(),
  setLatLng: jest.fn(),
});

const leafletMock = {
  polyline: jest.fn(() => createLayerStub()),
  marker: jest.fn(() => createLayerStub()),
  circleMarker: jest.fn(() => createLayerStub()),
  layerGroup: jest.fn(() => ({
    addTo: jest.fn().mockReturnThis(),
    clearLayers: jest.fn(),
    addLayer: jest.fn(),
    removeLayer: jest.fn(),
    eachLayer: jest.fn(),
    hasLayer: jest.fn().mockReturnValue(false),
  })),
  tileLayer: jest.fn(() => ({
    addTo: jest.fn().mockReturnThis(),
    remove: jest.fn(),
  })),
  canvas: jest.fn(() => ({})),
  control: Object.assign(jest.fn(() => ({ addTo: jest.fn().mockReturnThis(), remove: jest.fn() })), {
    zoom: jest.fn(() => ({ addTo: jest.fn().mockReturnThis(), remove: jest.fn() })),
    layers: jest.fn(() => ({ addTo: jest.fn().mockReturnThis(), remove: jest.fn() })),
  }),
  map: jest.fn(() => ({
    getZoom: jest.fn().mockReturnValue(15),
    setView: jest.fn(),
    on: jest.fn(),
    off: jest.fn(),
    fitBounds: jest.fn(),
    invalidateSize: jest.fn(),
    remove: jest.fn(),
  })),
  latLng: jest.fn((lat: number, lng: number) => ({ lat, lng })),
  latLngBounds: jest.fn(() => ({
    extend: jest.fn().mockReturnThis(),
    isValid: jest.fn().mockReturnValue(true),
  })),
  icon: jest.fn(() => ({})),
  divIcon: jest.fn(() => ({})),
  popup: jest.fn(() => ({
    setContent: jest.fn().mockReturnThis(),
    setLatLng: jest.fn().mockReturnThis(),
    openOn: jest.fn().mockReturnThis(),
  })),
};

(globalThis as unknown as { L: typeof leafletMock }).L = leafletMock;

beforeEach(() => {
  jest.clearAllMocks();
  delete window.ReviewConfig;
  delete window.initialPipelineStatus;
  delete window.latestPipelineStatus;
});
