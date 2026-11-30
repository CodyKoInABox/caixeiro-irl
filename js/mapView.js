import { edgeKey } from './geo.js';
import { measurePath, pointAlong, reversedPath } from './polyline.js';
import {
  Map as MapLibreMap,
  NavigationControl,
  setWorkerUrl,
} from '../vendor/maplibre-gl.js';

const workerUrl = new URL('../vendor/maplibre-gl-worker.js', import.meta.url);
setWorkerUrl(workerUrl.href);

const STYLES = {
  light: 'https://tiles.openfreemap.org/styles/liberty',
  dark: 'https://tiles.openfreemap.org/styles/dark',
};

const EMPTY = { type: 'FeatureCollection', features: [] };

const LOCALE = {
  'FullscreenControl.Enter': 'Tela cheia',
  'FullscreenControl.Exit': 'Sair da tela cheia',
  'GeolocateControl.FindMyLocation': 'Encontrar minha localização',
  'GeolocateControl.LocationNotAvailable': 'Localização indisponível',
  'LogoControl.Title': 'Logotipo do MapLibre',
  'Map.Title': 'Mapa',
  'Marker.Title': 'Marcador do mapa',
  'NavigationControl.ResetBearing': 'Arraste para girar. Clique para voltar o norte',
  'NavigationControl.ZoomIn': 'Aproximar',
  'NavigationControl.ZoomOut': 'Afastar',
  'Popup.Close': 'Fechar janela',
  'ScaleControl.Feet': 'pés',
  'ScaleControl.Meters': 'm',
  'ScaleControl.Kilometers': 'km',
  'ScaleControl.Miles': 'mi',
  'ScaleControl.NauticalMiles': 'mn',
  'GlobeControl.Enable': 'Ativar globo',
  'GlobeControl.Disable': 'Desativar globo',
  'TerrainControl.Enable': 'Ativar relevo',
  'TerrainControl.Disable': 'Desativar relevo',
  'CooperativeGesturesHandler.WindowsHelpText': 'Use Ctrl e a rolagem para ampliar o mapa',
  'CooperativeGesturesHandler.MacHelpText': 'Use ⌘ e a rolagem para ampliar o mapa',
  'CooperativeGesturesHandler.MobileHelpText': 'Use dois dedos para mover o mapa',
};

export function createMap(container, options) {
  const view = {
    onMapClick: null,
    onDragStart: null,
    onDrag: null,
    onDragEnd: null,
    onMapError: null,
  };

  const state = {
    theme: options.theme === 'dark' ? 'dark' : 'light',
    ready: false,
    isolate: false,
    dense: false,
    hasStreet: false,
    dragId: null,
    dragMoved: false,
    suppressClick: false,
    clickTimer: 0,
    edgeSerial: 0,
    antSerial: 0,
    antFrame: 0,
    tileNotified: false,
    edgeById: new Map(),
    travel: new Map(),
    levels: new Map(),
    bestKeys: new Set(),
    bestRoute: null,
    antPositions: new Map(),
    pointCollection: EMPTY,
    edgeCollection: EMPTY,
    antCollection: EMPTY,
    bestCollection: EMPTY,
    buildNetwork: EMPTY,
    buildRoutes: EMPTY,
  };

  const map = new MapLibreMap({
    container,
    style: STYLES[state.theme],
    center: options.center,
    zoom: options.zoom,
    attributionControl: false,
    locale: LOCALE,
    fadeDuration: 80,
    refreshExpiredTiles: false,
    maxPitch: 60,
  });

  map.addControl(new NavigationControl({ showCompass: true, visualizePitch: true }), 'top-right');
  map.getCanvas().style.cursor = 'crosshair';

  map.on('style.load', () => {
    installLayers();
    pushAll();
    map.once('idle', () => reapplyStates());
  });

  map.on('error', (event) => {
    const message = String(event?.error?.message || '');
    const url = String(event?.error?.url || '');
    if (state.tileNotified) return;
    if (!/tile|sprite|glyph|style|fetch|ajax|network|failed/i.test(`${message} ${url}`)) return;
    state.tileNotified = true;
    view.onMapError?.(message || 'tiles');
  });

  const ready = new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      state.ready = true;
      try { map.resize(); } catch { /* estilo ainda não chegou */ }
      resolve();
    };
    map.on('load', finish);
    window.setTimeout(finish, 8000);
  });

  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => map.resize());
    observer.observe(container);
  }

  map.on('mousedown', 'points-circle', startDrag);
  map.on('touchstart', 'points-circle', startDrag);
  map.on('mousemove', (event) => {
    if (state.dragId) moveDrag(event);
    else updateCursor(event);
  });
  map.on('touchmove', (event) => {
    if (state.dragId) moveDrag(event);
  });
  map.on('mouseup', endDrag);
  map.on('touchend', endDrag);
  map.on('click', (event) => {
    if (state.suppressClick) {
      state.suppressClick = false;
      return;
    }
    if (hitPoint(event.point)) return;
    window.clearTimeout(state.clickTimer);
    const lng = event.lngLat.lng;
    const lat = event.lngLat.lat;
    state.clickTimer = window.setTimeout(() => {
      view.onMapClick?.(lng, lat);
    }, 250);
  });
  map.on('dblclick', () => {
    window.clearTimeout(state.clickTimer);
  });

  function installLayers() {
    if (map.getSource('points')) return;
    map.addSource('build-network', { type: 'geojson', data: state.buildNetwork });
    map.addSource('build-routes', { type: 'geojson', data: state.buildRoutes });
    map.addSource('edges', { type: 'geojson', data: state.edgeCollection });
    map.addSource('best-route', { type: 'geojson', data: state.bestCollection });
    map.addSource('points', { type: 'geojson', data: state.pointCollection });
    map.addSource('ants', { type: 'geojson', data: state.antCollection });

    const ink = state.theme === 'dark' ? '#f4efe6' : '#1c1914';
    const halo = state.theme === 'dark' ? '#101418' : '#fffdf8';

    map.addLayer({
      id: 'build-network-line',
      type: 'line',
      source: 'build-network',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': state.theme === 'dark' ? '#8ea2b4' : '#6d6252',
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.7, 15, 1.8],
        'line-opacity': 0.5,
        'line-opacity-transition': { duration: 400 },
      },
    });

    map.addLayer({
      id: 'build-routes-line',
      type: 'line',
      source: 'build-routes',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#0ea5e9',
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2, 15, 4.5],
        'line-opacity': 0.9,
        'line-opacity-transition': { duration: 400 },
      },
    });

    map.addLayer({
      id: 'edges-line',
      type: 'line',
      source: 'edges',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': [
          'case',
          ['boolean', ['feature-state', 'travel'], false],
          '#e6b325',
          ['boolean', ['feature-state', 'best'], false],
          '#e23b8a',
          ['interpolate', ['linear'], ['coalesce', ['feature-state', 'level'], 0],
            0, '#2f9e44',
            0.55, '#f0a202',
            1, '#d7263d'],
        ],
        'line-width': [
          'interpolate', ['linear'], ['zoom'],
          10, ['case', ['boolean', ['feature-state', 'best'], false], 4, 1.4],
          15, ['case', ['boolean', ['feature-state', 'best'], false], 7, 3.2],
        ],
        'line-opacity': state.dense ? 0.34 : 0.9,
      },
    });

    map.addLayer({
      id: 'best-route',
      type: 'line',
      source: 'best-route',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#e23b8a',
        'line-width': 5,
        'line-opacity': 0,
      },
    });

    map.addLayer({
      id: 'points-circle',
      type: 'circle',
      source: 'points',
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 5, 16, 9],
        'circle-color': '#c2410c',
        'circle-stroke-width': 1.6,
        'circle-stroke-color': '#fffdf8',
      },
    });

    map.addLayer({
      id: 'points-label',
      type: 'symbol',
      source: 'points',
      layout: {
        'text-field': ['get', 'name'],
        'text-font': ['Noto Sans Regular'],
        'text-size': 12,
        'text-offset': [0, 1.05],
        'text-anchor': 'top',
        'text-optional': true,
        'text-max-width': 10,
      },
      paint: {
        'text-color': ink,
        'text-halo-color': halo,
        'text-halo-width': 1.2,
      },
    });

    map.addLayer({
      id: 'ants-circle',
      type: 'circle',
      source: 'ants',
      paint: {
        'circle-radius': 4.5,
        'circle-color': '#f5c518',
        'circle-stroke-width': 1,
        'circle-stroke-color': '#1c1914',
      },
    });

    applyOpacity();
  }

  function pushAll() {
    pushSource('points', state.pointCollection);
    pushSource('edges', state.edgeCollection);
    pushSource('ants', state.antCollection);
    pushSource('best-route', state.bestCollection);
    pushSource('build-network', state.buildNetwork);
    pushSource('build-routes', state.buildRoutes);
  }

  function pushSource(id, data) {
    const source = map.getSource(id);
    if (source) source.setData(data);
  }

  function reapplyStates() {
    for (const [edgeId, feature] of state.edgeById) {
      paintEdge(feature.id, {
        level: normalize(state.levels.get(edgeId) || 0),
        best: state.bestKeys.has(edgeId),
        travel: false,
      });
    }
    applyOpacity();
  }

  function paintEdge(id, values) {
    if (!map.getSource('edges')) return;
    map.setFeatureState({ source: 'edges', id }, values);
  }

  function normalize(level) {
    return Math.max(0, Math.min(1, level / 5));
  }

  function applyOpacity() {
    if (!map.getLayer('edges-line')) return;
    const base = state.dense ? 0.34 : 0.9;
    if (state.isolate && state.hasStreet) {
      map.setPaintProperty('edges-line', 'line-opacity', 0);
      map.setPaintProperty('best-route', 'line-opacity', 1);
      return;
    }
    if (state.isolate) {
      map.setPaintProperty('edges-line', 'line-opacity', [
        'case',
        ['boolean', ['feature-state', 'best'], false],
        1,
        0,
      ]);
    } else {
      map.setPaintProperty('edges-line', 'line-opacity', base);
    }
    map.setPaintProperty('best-route', 'line-opacity', state.hasStreet ? 0.95 : 0);
  }

  function hitPoint(point) {
    if (!map.getLayer('points-circle')) return false;
    return map.queryRenderedFeatures(point, { layers: ['points-circle'] }).length > 0;
  }

  function updateCursor(event) {
    map.getCanvas().style.cursor = hitPoint(event.point) ? 'grab' : 'crosshair';
  }

  function startDrag(event) {
    const feature = event.features?.[0];
    if (!feature) return;
    event.preventDefault();
    window.clearTimeout(state.clickTimer);
    state.dragId = feature.properties.id;
    state.dragMoved = false;
    map.dragPan.disable();
    map.getCanvas().style.cursor = 'grabbing';
    view.onDragStart?.(state.dragId);
  }

  function moveDrag(event) {
    if (!state.dragId) return;
    state.dragMoved = true;
    view.onDrag?.(state.dragId, event.lngLat.lng, event.lngLat.lat);
  }

  function endDrag() {
    if (!state.dragId) return;
    const id = state.dragId;
    const moved = state.dragMoved;
    state.dragId = null;
    state.dragMoved = false;
    map.dragPan.enable();
    map.getCanvas().style.cursor = 'crosshair';
    if (moved) {
      state.suppressClick = true;
      view.onDragEnd?.(id);
    }
  }

  function reducedMotion() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  view.ready = ready;
  view.getMap = () => map;
  view.getTheme = () => state.theme;
  view.getBounds = () => {
    if (!state.ready) return null;
    try {
      return map.getBounds();
    } catch {
      return null;
    }
  };

  view.flyTo = (lng, lat, zoom) => {
    const current = map.getZoom();
    const target = Number.isFinite(zoom) ? zoom : Math.max(12, Math.min(current, 15));
    map.flyTo({ center: [lng, lat], zoom: target, essential: true });
  };

  view.setTheme = (theme) => {
    const next = theme === 'dark' ? 'dark' : 'light';
    if (next === state.theme) return;
    state.theme = next;
    map.setStyle(STYLES[next]);
  };

  view.setPoints = (points) => {
    state.pointCollection = {
      type: 'FeatureCollection',
      features: points.map((point) => ({
        type: 'Feature',
        id: point.id,
        properties: { id: point.id, name: point.name },
        geometry: { type: 'Point', coordinates: [point.lng, point.lat] },
      })),
    };
    pushSource('points', state.pointCollection);
  };

  view.showEdges = (points, geometryByKey = null) => {
    state.edgeSerial += 1;
    state.edgeById = new Map();
    state.travel = new Map();
    state.levels = new Map();
    state.bestKeys = new Set();
    state.bestRoute = null;
    state.hasStreet = false;
    state.bestCollection = EMPTY;
    state.dense = points.length > 15;
    const features = [];
    let id = 0;
    for (let index = 0; index < points.length; index += 1) {
      for (let other = index + 1; other < points.length; other += 1) {
        const left = points[index];
        const right = points[other];
        const edgeId = edgeKey(left.id, right.id);
        const spec = normalizeSpec(geometryByKey?.[edgeId], left, right);
        if (spec.street) state.hasStreet = true;
        const feature = {
          type: 'Feature',
          id,
          properties: { edgeId },
          geometry: geometryFromSpec(spec),
        };
        features.push(feature);
        state.edgeById.set(edgeId, feature);
        state.travel.set(edgeId, makeTravel(spec));
        id += 1;
      }
    }
    state.edgeCollection = { type: 'FeatureCollection', features };
    pushSource('edges', state.edgeCollection);
    pushSource('best-route', state.bestCollection);
    applyOpacity();
    return state.edgeSerial;
  };

  view.edgesReady = (serial) => new Promise((resolve) => {
    const started = performance.now();
    let settled = false;
    const finish = () => {
      if (settled) return;
      const cancelled = serial !== state.edgeSerial;
      const loaded = !!(map.getSource('edges') && map.isSourceLoaded('edges'));
      if (!cancelled && !loaded && performance.now() - started < 1200) return;
      settled = true;
      map.off('idle', finish);
      resolve();
    };
    map.on('idle', finish);
    window.setTimeout(finish, 1300);
  });

  view.clearSimulation = () => {
    state.edgeSerial += 1;
    state.antSerial += 1;
    state.edgeById = new Map();
    state.travel = new Map();
    state.levels = new Map();
    state.bestKeys = new Set();
    state.bestRoute = null;
    state.antPositions = new Map();
    state.hasStreet = false;
    state.edgeCollection = EMPTY;
    state.antCollection = EMPTY;
    state.bestCollection = EMPTY;
    if (state.antFrame) {
      cancelAnimationFrame(state.antFrame);
      state.antFrame = 0;
    }
    pushSource('edges', EMPTY);
    pushSource('ants', EMPTY);
    pushSource('best-route', EMPTY);
    applyOpacity();
  };

  view.hasEdges = () => state.edgeById.size > 0;

  view.paintBuild = (network, routes) => {
    state.buildNetwork = network || EMPTY;
    state.buildRoutes = routes || EMPTY;
    pushSource('build-network', state.buildNetwork);
    pushSource('build-routes', state.buildRoutes);
  };

  view.fadeBuild = () => {
    setBuildOpacity(0);
  };

  view.resetBuild = () => {
    setBuildOpacity(null);
    view.paintBuild(EMPTY, EMPTY);
  };

  view.setPheromone = (edgeId, level) => {
    state.levels.set(edgeId, level);
    const feature = state.edgeById.get(edgeId);
    if (!feature) return;
    paintEdge(feature.id, {
      level: normalize(level),
      best: state.bestKeys.has(edgeId),
    });
  };

  view.setBestRoute = (route) => {
    state.bestRoute = route || null;
    state.bestKeys = new Set();
    if (route) {
      for (let index = 0; index < route.length - 1; index += 1) {
        state.bestKeys.add(edgeKey(route[index], route[index + 1]));
      }
    }
    for (const [edgeId, feature] of state.edgeById) {
      paintEdge(feature.id, {
        level: normalize(state.levels.get(edgeId) || 0),
        best: state.bestKeys.has(edgeId),
      });
    }
    refreshBestLine();
  };

  view.setEdgeGeometry = (edgeId, spec) => {
    const feature = state.edgeById.get(edgeId);
    if (!feature || !spec?.coordinates || spec.coordinates.length < 2) return;
    const travel = makeTravel(spec);
    state.travel.set(edgeId, travel);
    feature.geometry = geometryFromSpec(spec);
    if (spec.street) state.hasStreet = true;
    pushSource('edges', state.edgeCollection);
    reapplyStates();
    if (state.bestKeys.has(edgeId)) refreshBestLine();
  };

  view.setBestGeometry = (geometry) => {
    state.hasStreet = true;
    state.bestCollection = {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry }],
    };
    pushSource('best-route', state.bestCollection);
    applyOpacity();
  };

  view.setIsolate = (on) => {
    state.isolate = !!on;
    applyOpacity();
  };

  view.edgeIds = () => [...state.edgeById.keys()];

  view.getEdgeState = (edgeId) => {
    const feature = state.edgeById.get(edgeId);
    if (!feature || !map.getSource('edges')) return null;
    return map.getFeatureState({ source: 'edges', id: feature.id });
  };

  view.antCount = () => state.antPositions.size;

  view.antPositions = () => [...state.antPositions.entries()].map(([id, coordinates]) => ({
    id,
    lng: coordinates[0],
    lat: coordinates[1],
  }));

  view.edgeGeometry = (edgeId) => state.edgeById.get(edgeId)?.geometry || null;

  view.animateAnt = (antId, fromId, toId, duration, isCancelled) => {
    const edgeId = edgeKey(fromId, toId);
    const travel = state.travel.get(edgeId);
    const feature = state.edgeById.get(edgeId);
    if (!travel) return Promise.resolve();
    const path = travel.fromId === fromId ? travel.forward : travel.backward;
    const ms = reducedMotion() ? 0 : duration;
    const place = (t) => {
      const [lng, lat] = pointAlong(path, t);
      state.antPositions.set(antId, [lng, lat]);
      scheduleAnts();
    };
    if (ms <= 16) {
      place(1);
      return Promise.resolve();
    }
    if (feature) {
      paintEdge(feature.id, {
        level: normalize(state.levels.get(feature.properties.edgeId) || 0),
        best: state.bestKeys.has(feature.properties.edgeId),
        travel: true,
      });
    }
    return new Promise((resolve) => {
      const started = performance.now();
      const step = (now) => {
        if (isCancelled?.()) {
          if (feature) paintEdge(feature.id, { travel: false });
          resolve();
          return;
        }
        const progress = Math.min(1, (now - started) / ms);
        place(progress);
        if (progress < 1) requestAnimationFrame(step);
        else {
          if (feature) {
            paintEdge(feature.id, {
              level: normalize(state.levels.get(feature.properties.edgeId) || 0),
              best: state.bestKeys.has(feature.properties.edgeId),
              travel: false,
            });
          }
          resolve();
        }
      };
      requestAnimationFrame(step);
    });
  };

  function setBuildOpacity(value) {
    const layers = [['build-network-line', 0.5], ['build-routes-line', 0.9]];
    for (const [id, base] of layers) {
      if (map.getLayer(id)) map.setPaintProperty(id, 'line-opacity', value ?? base);
    }
  }

  function normalizeSpec(spec, left, right) {
    if (spec?.coordinates?.length >= 2 && spec.fromId && spec.toId) return spec;
    const from = left.id < right.id ? left : right;
    const to = left.id < right.id ? right : left;
    return {
      coordinates: [[from.lng, from.lat], [to.lng, to.lat]],
      fromId: from.id,
      toId: to.id,
      street: false,
    };
  }

  function geometryFromSpec(spec) {
    if (spec.alternate?.length >= 2) {
      return { type: 'MultiLineString', coordinates: [spec.coordinates, spec.alternate] };
    }
    return { type: 'LineString', coordinates: spec.coordinates };
  }

  function makeTravel(spec) {
    const forward = measurePath(spec.coordinates);
    const backward = spec.alternate?.length >= 2
      ? measurePath(spec.alternate)
      : reversedPath(forward);
    return {
      fromId: spec.fromId,
      toId: spec.toId,
      forward,
      backward,
      street: !!spec.street,
    };
  }

  function refreshBestLine() {
    if (!state.hasStreet || !state.bestRoute || state.bestRoute.length < 2) {
      if (state.hasStreet) {
        state.bestCollection = EMPTY;
        pushSource('best-route', state.bestCollection);
        applyOpacity();
      }
      return;
    }
    const coordinates = [];
    for (let index = 0; index < state.bestRoute.length - 1; index += 1) {
      const fromId = state.bestRoute[index];
      const toId = state.bestRoute[index + 1];
      const travel = state.travel.get(edgeKey(fromId, toId));
      if (!travel) continue;
      const path = travel.fromId === fromId ? travel.forward : travel.backward;
      const part = path.coordinates;
      if (!part?.length) continue;
      if (!coordinates.length) coordinates.push(...part);
      else coordinates.push(...part.slice(1));
    }
    if (coordinates.length < 2) return;
    state.bestCollection = {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        properties: {},
        geometry: { type: 'LineString', coordinates },
      }],
    };
    pushSource('best-route', state.bestCollection);
    applyOpacity();
  }

  function scheduleAnts() {
    if (state.antFrame) return;
    const serial = state.antSerial;
    state.antFrame = requestAnimationFrame(() => {
      state.antFrame = 0;
      if (serial !== state.antSerial) return;
      const features = [];
      for (const [id, coordinates] of state.antPositions) {
        features.push({
          type: 'Feature',
          properties: { id },
          geometry: { type: 'Point', coordinates },
        });
      }
      state.antCollection = { type: 'FeatureCollection', features };
      pushSource('ants', state.antCollection);
    });
  }

  return view;
}
