import { ACO } from './aco.js';
import {
  DEFAULT_VIEW,
  buildHaversineMatrix,
  edgeKey,
  formatKm,
  haversineKm,
  maxSpanKm,
} from './geo.js';
import { createMap } from './mapView.js';
import { createOverpass } from './overpass.js';
import {
  MAX_POINTS,
  createPlaceSearch,
  createPoints,
  loadPresetCatalog,
  randomCoordinates,
} from './places.js';
import { createRouter } from './routing.js';
import { createStreetBuild } from './streetBuild.js';
import { graphLines } from './roads.js';
import { createUI } from './ui.js';

const ui = createUI();
const points = createPoints();
const overpass = createOverpass();
const router = createRouter();
const build = createStreetBuild({
  render: (network, routes) => mapView.paintBuild(network, routes),
  reducedMotion: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
});

function renderedTheme() {
  const content = document.querySelector('meta[name="color-scheme"]')?.content;
  if (content === 'dark' || content === 'light') return content;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

const mapView = createMap(document.getElementById('map'), {
  theme: renderedTheme(),
  center: [DEFAULT_VIEW.lng, DEFAULT_VIEW.lat],
  zoom: DEFAULT_VIEW.zoom,
});

let token = 0;
let running = false;
let aco = null;
let effectiveMetric = 'haversine';
let sampleSeq = 0;
let markSeq = 0;
let poiBusy = false;
let catalog = null;
let presetToken = 0;
let dragCleared = false;

const search = createPlaceSearch({
  onResults(items, query) {
    ui.showSearchResults(items, query);
  },
  onError() {
    ui.banner('search', 'A busca de lugares falhou. O mapa continua disponível.');
  },
});

mapView.onMapClick = (lng, lat) => {
  markSeq += 1;
  const added = points.add({
    name: `Marcação ${markSeq}`,
    lng,
    lat,
    source: 'click',
  });
  if (!added.ok) {
    ui.banner('points', 'O limite é 100 pontos.');
    return;
  }
  stopAndClear(hadWork() ? 'Pontos alterados. Simulação zerada.' : null);
  refreshPoints();
};

mapView.onDragStart = () => {
  dragCleared = false;
};

mapView.onDrag = (id, lng, lat) => {
  if (!dragCleared) {
    dragCleared = true;
    const had = hadWork();
    stopAndClear(had ? 'Distâncias atualizadas. Simulação zerada.' : null);
  }
  points.move(id, lng, lat);
  mapView.setPoints(points.all());
  ui.setSpan(maxSpanKm(points.all()));
};

mapView.onDragEnd = () => {
  if (dragCleared) refreshPoints();
};

mapView.onMapError = () => {
  ui.banner('tiles', 'Não foi possível carregar parte do mapa. A simulação no navegador continua.');
};

ui.on('simulate', () => { simulate(); });
ui.on('reset', () => {
  stopAndClear('Simulação reiniciada. Pronta para simular.');
});
ui.on('clear', () => {
  points.clear();
  stopAndClear('Pontos removidos. Simulação zerada.');
  refreshPoints();
});
ui.on('sample', () => sampleVisible());
ui.on('poi', () => loadPois());
ui.on('preset', (id) => applyPreset(id, { initial: false }));
ui.on('remove', (id) => {
  points.remove(id);
  stopAndClear(hadWork() ? 'Pontos alterados. Simulação zerada.' : null);
  refreshPoints();
});
ui.on('search', (text, immediate) => {
  if (immediate) {
    const started = search.submit(text);
    if (!started) ui.banner('search', 'Digite pelo menos 3 caracteres.');
    return;
  }
  search.query(text);
});
ui.on('search-pick', (place) => {
  mapView.flyTo(place.lng, place.lat);
  ui.showSearchResults([], '');
  const input = document.getElementById('place-search');
  input.value = place.label;
});
ui.on('theme', (mode) => mapView.setTheme(mode));
ui.on('metric', () => {
  if (running) return;
  ui.setMetric(ui.metricMode());
});
ui.on('isolate', () => {
  const next = !ui.isIsolate();
  ui.setIsolate(next);
  mapView.setIsolate(next);
});
ui.on('param', (key, value) => {
  if (!aco) return;
  if (key === 'alpha') aco.setAlpha(value);
  if (key === 'beta') aco.setBeta(value);
  if (key === 'delay') aco.setIterationDelay(value * 1.5);
  if (key === 'iterations') aco.setMaxIterations(value);
  if (key === 'ants') aco.setNumAnts(value);
  if (key === 'evaporation') aco.setEvaporationRate(value);
  if (key === 'pheromone') aco.setPheromoneConstant(value);
  if (key === 'reinforcement') aco.setBestPathReinforcement(value);
  if (key === 'fullSpeed') aco.setFullSpeed(value);
});

function hadWork() {
  return running || ui.hasResult() || mapView.hasEdges();
}

function clearBuild() {
  build.clear();
  mapView.resetBuild();
  ui.setMapStage(null);
}

function stopAndClear(message) {
  token += 1;
  aco?.cancel();
  aco = null;
  running = false;
  ui.setRunning(false);
  ui.setBusy(false);
  ui.setProgress(0, 'Aguardando simulação');
  ui.setIsolate(false);
  mapView.setIsolate(false);
  mapView.clearSimulation();
  clearBuild();
  ui.resetStats();
  ui.setMetric(ui.metricMode());
  if (message) {
    ui.setLive(message);
    ui.logActivity(message);
  }
}

function handleProgress({ stage, iteration, maxIterations, fraction }) {
  const overall = ((iteration - 1) + fraction) / maxIterations;
  const stageText = stage === 'pheromones'
    ? 'atualizando feromônios'
    : 'formigas percorrendo as cidades';
  ui.setProgress(overall, `Iteração ${iteration}/${maxIterations}: ${stageText}`);
}

function refreshPoints() {
  const all = points.all();
  mapView.setPoints(all);
  ui.renderPoints(all);
  ui.setSpan(maxSpanKm(all));
  ui.setPerformance(all.length);
}

function suggestAnts(count) {
  ui.setAnts(Math.max(1, Math.min(100, Math.floor(count / 2) || 1)));
}

async function applyPreset(id, { initial }) {
  if (!catalog) return;
  const mine = ++presetToken;
  const wasRunning = running;
  let preset;
  try {
    preset = await catalog.load(id);
  } catch {
    ui.banner('points', 'Não foi possível carregar o preset.');
    return;
  }
  if (mine !== presetToken) return;
  stopAndClear(wasRunning ? 'Simulação anterior cancelada.' : (initial ? '' : 'Preset carregado.'));
  if (!initial && wasRunning) ui.setLive('Simulação anterior cancelada.');
  else if (!initial) ui.setLive(`${preset.name} carregado.`);
  points.replace(preset.places.map((place) => ({ ...place, source: 'preset' })));
  refreshPoints();
  suggestAnts(points.count());
  if (!initial && Number.isFinite(preset.center.lng) && Number.isFinite(preset.center.lat)) {
    mapView.flyTo(preset.center.lng, preset.center.lat, preset.zoom);
  }
  if (initial) ui.setLive('Manhattan na tela. Clique no mapa ou simule.');
}

async function sampleVisible() {
  const bounds = mapView.getBounds();
  if (!bounds) {
    ui.banner('points', 'O mapa ainda não está pronto.');
    return;
  }
  const wanted = ui.sampleCount();
  const room = MAX_POINTS - points.count();
  if (room <= 0) {
    ui.banner('points', 'O limite é 100 pontos.');
    return;
  }
  const take = Math.min(wanted, room);
  const had = hadWork();
  stopAndClear(had ? 'Pontos alterados. Simulação zerada.' : null);
  for (const place of randomCoordinates(bounds, take)) {
    sampleSeq += 1;
    points.add({ name: `Sorteio ${sampleSeq}`, ...place, source: 'sample' });
  }
  refreshPoints();
  ui.setLive(`${take.toLocaleString('pt-BR')} pontos sorteados na área visível.`);
  if (take < wanted) ui.banner('points', `O limite é 100 pontos. Foram adicionados ${take}.`);
}

async function loadPois() {
  if (poiBusy) return;
  const bounds = mapView.getBounds();
  if (!bounds) {
    ui.banner('poi', 'O mapa ainda não está pronto.');
    return;
  }
  poiBusy = true;
  ui.setPoiBusy(true);
  try {
    const pois = await overpass.search(ui.poiCategory(), bounds);
    if (!pois.length) {
      ui.banner('poi', 'Nenhum lugar desse tipo na área visível. Use um preset ou sorteie pontos.');
      return;
    }
    const existing = points.all();
    const fresh = pois.filter((poi) => {
      if (existing.some((point) => point.osmKey === poi.id)) return false;
      if (existing.some((point) => haversineKm(point, poi) < 0.035)) return false;
      return true;
    });
    if (!fresh.length) {
      ui.banner('poi', 'Esses POIs já estão no mapa. O restante da simulação continua disponível.');
      return;
    }
    if (points.count() >= MAX_POINTS) {
      ui.banner('points', 'O limite é 100 pontos.');
      return;
    }
    let added = 0;
    const had = hadWork();
    stopAndClear(had ? 'Pontos alterados. Simulação zerada.' : null);
    for (const poi of fresh) {
      const result = points.add({
        name: poi.name,
        lng: poi.lng,
        lat: poi.lat,
        source: 'poi',
        osmKey: poi.id,
      });
      if (result.ok) added += 1;
      if (points.count() >= MAX_POINTS) break;
    }
    refreshPoints();
    if (!added) {
      ui.banner('poi', 'Esses POIs já estão no mapa. O restante da simulação continua disponível.');
    } else {
      ui.setLive(`${added.toLocaleString('pt-BR')} pontos de interesse adicionados.`);
      if (points.count() >= MAX_POINTS) ui.banner('points', 'O limite é 100 pontos.');
    }
  } catch (error) {
    if (error?.code === 'bbox') {
      ui.banner('poi', 'Aproxime o mapa para buscar POIs. A área visível está grande demais.');
    } else {
      ui.banner('poi', 'Não foi possível buscar POIs. Use um preset ou sorteie pontos na área visível.');
    }
  } finally {
    poiBusy = false;
    ui.setPoiBusy(false);
  }
}

async function simulate() {
  if (running) return;
  const all = points.all();
  if (all.length < 2) {
    ui.banner('points', 'Adicione pelo menos 2 pontos para simular.');
    return;
  }
  const my = ++token;
  running = true;
  aco = null;
  ui.setRunning(true);
  ui.setIsolate(false);
  mapView.setIsolate(false);
  ui.resetStats();
  ui.setLive('Simulando…');
  ui.setBusy(true);
  ui.setProgress(0, 'Preparando simulação…');
  clearBuild();
  const settings = ui.params();
  ui.logActivity(
    `Simulação iniciada: ${all.length} pontos, ${settings.numAnts} formigas, ${settings.maxIterations} iterações${settings.isFullSpeed ? ' (velocidade máxima)' : ''}`,
  );
  const names = new Map(all.map((point) => [point.id, point.name]));
  const mode = ui.metricMode();
  let distances = buildHaversineMatrix(all);
  let geometries = null;
  let report = null;

  if (mode === 'osrm') {
    ui.setMetric('osrm');
    ui.setLive('Consultando a malha viária…');
    try {
      report = await router.network(all, {
        shouldAbort: () => my !== token,
        onProgress: (text) => {
          if (my !== token) return;
          ui.setRoadProgress(text);
          ui.setLive(text);
          ui.setProgress(null, text);
          ui.setMapStage(text);
        },
        onNetwork: (graph) => {
          if (my === token) build.addNetwork(graphLines(graph));
        },
        onRoute: (coords) => {
          if (my === token) build.addRoute(coords);
        },
      });
    } catch {
      if (my !== token) return;
      distances = buildHaversineMatrix(all);
      report = { source: 'haversine', reason: 'both', distances };
      ui.banner('route', 'Erro ao consultar as ruas. Esta simulação usa linha reta (haversine).');
    }
    if (my !== token || report?.aborted) return;
    distances = report.distances;
    geometries = report.geometries;
    const notice = roadNotice(report);
    if (notice) ui.banner('route', notice);
    if (!build.idle()) ui.setMapStage('Desenhando as ruas…');
    await build.settle(1200);
    if (my !== token) return;
    mapView.fadeBuild();
    build.stop();
    ui.setMapStage(null);
  } else {
    report = { source: 'haversine', chosen: true };
    router.forget();
  }

  if (my !== token) return;
  effectiveMetric = report.source === 'osm' || report.source === 'osrm' ? report.source : 'haversine';
  ui.setMetric(report.chosen ? 'haversine' : report);
  const serial = mapView.showEdges(all, geometries);
  await mapView.edgesReady(serial);
  if (my !== token) return;

  const active = new ACO(all.map((point) => point.id), distances, {
    ...ui.params(),
    onAntMove: async (antId, fromId, toId) => {
      if (my !== token || active.cancelled) return;
      const spec = await router.ensureGeometry(fromId, toId, {
        shouldAbort: () => my !== token || active.cancelled,
      });
      if (my !== token || active.cancelled) return;
      if (spec) mapView.setEdgeGeometry(edgeKey(fromId, toId), spec);
      const params = ui.params();
      await mapView.animateAnt(
        antId,
        fromId,
        toId,
        params.isFullSpeed ? 0 : params.delayMs,
        () => my !== token || active.cancelled,
      );
    },
    onPheromoneUpdate: (edgeId, level) => {
      if (my !== token) return;
      mapView.setPheromone(edgeId, level);
    },
    onProgress: handleProgress,
    onIterationComplete: (iteration, route, distance) => {
      if (my !== token) return;
      ui.setIteration(iteration);
      if (Number.isFinite(distance)) ui.setBest(distance);
      if (route) mapView.setBestRoute(route);
      const total = active.maxIterations;
      ui.setProgress(iteration / total, `Iteração ${iteration}/${total} concluída`);
      const bestText = Number.isFinite(distance) ? `${formatKm(distance)} km` : '-';
      ui.logActivity(`Iteração ${iteration}/${total} concluída. Melhor distância: ${bestText}`);
    },
  });
  aco = active;

  try {
    const result = await active.start();
    if (my !== token || result.cancelled) return;
    ui.setLive('Simulação concluída.');
    if (result.route) mapView.setBestRoute(result.route);
    const routeText = result.route ? result.route.map((id) => names.get(id) ?? id).join(' → ') : '-';
    ui.setProgress(1, 'Simulação concluída');
    ui.logActivity(`Concluída. Melhor rota: ${routeText}`, 'success');
  } catch {
    if (my !== token) return;
    ui.banner('route', 'Erro ao executar a simulação.');
    ui.setLive('A simulação parou por um erro.');
    ui.setProgress(null, 'Erro na simulação');
    ui.logActivity('A simulação parou por um erro.', 'error');
  } finally {
    if (my === token) {
      running = false;
      aco = null;
      ui.setRunning(false);
      ui.setBusy(false);
    }
  }
}

async function boot() {
  ui.setMetric('haversine');
  ui.setIsolate(false);
  ui.renderPoints([]);
  ui.setPerformance(0);
  ui.setSpan(0);
  ui.setLive('Carregando o mapa…');
  await mapView.ready;
  document.documentElement.dataset.mapReady = 'true';
  try {
    catalog = await loadPresetCatalog();
    ui.setPresets(catalog.list, 'manhattan');
    await applyPreset('manhattan', { initial: true });
  } catch {
    ui.banner('points', 'Não foi possível carregar os presets locais.');
    ui.setLive('Mapa pronto. Adicione pontos para simular.');
  }

  window.__caixeiro = {
    get points() { return points.all(); },
    get running() { return running; },
    get metric() { return effectiveMetric; },
    get token() { return token; },
    map: mapView.getMap(),
    edgeIds: () => mapView.edgeIds(),
    edgeState: (id) => mapView.getEdgeState(id),
    edgeGeometry: (id) => mapView.edgeGeometry(id),
    antCount: () => mapView.antCount(),
    antPositions: () => mapView.antPositions(),
    place: (lng, lat, name) => {
      markSeq += 1;
      const added = points.add({
        name: name || `Marcação ${markSeq}`,
        lng,
        lat,
        source: 'click',
      });
      if (!added.ok) return false;
      refreshPoints();
      return true;
    },
    style: () => mapView.getTheme(),
  };
}

function roadNotice(report) {
  if (!report) return null;
  if (report.source === 'haversine' && report.reason === 'area-both') {
    return 'A área passa de cerca de 3 km e o OSRM não respondeu. Esta simulação usa linha reta (haversine).';
  }
  if (report.source === 'haversine' && report.reason === 'both') {
    return 'A malha viária e o OSRM não responderam. Esta simulação usa linha reta (haversine).';
  }
  if (report.source === 'osrm' && report.reason === 'area') {
    const extra = report.partial ? ' Algumas ligações ficaram em linha reta.' : '';
    return `A área dos pontos passa de cerca de 3 km. A métrica é ruas via OSRM.${extra}`;
  }
  if (report.source === 'osrm') {
    const extra = report.partial ? ' Algumas ligações ficaram em linha reta.' : '';
    return `A malha viária não ficou disponível. A métrica é ruas via OSRM.${extra}`;
  }
  if (report.source === 'osm' && report.partial) {
    return 'Algumas ligações não tinham caminho na malha e foram medidas em linha reta.';
  }
  if (report.source === 'osm' && report.farIds?.length) {
    return 'Algum ponto ficou longe da rua mais próxima. O caminho ainda entra na malha.';
  }
  return null;
}

boot();
