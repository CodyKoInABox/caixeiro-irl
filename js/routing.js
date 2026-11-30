/**
 * Métrica das ruas. A ordem é malha OSM (A*) → OSRM → haversine.
 * A matriz e a geometria de cada aresta saem com a mesma forma nos três casos.
 */
import { buildHaversineMatrix, edgeKey } from './geo.js';
import { OVERPASS_ENDPOINTS } from './overpass.js';
import {
  MAX_WAYS,
  bboxKey,
  buildRoadGraph,
  buildRoadMatrix,
  coverageBbox,
  packGraph,
  roadQuery,
  unpackGraph,
} from './roads.js';

const OSRM = 'https://router.project-osrm.org';
const GRAPH_STORAGE = 'caixeiro-irl-roads-v1';
const PAIR_STORAGE = 'caixeiro-irl-osrm-pair';
const GRAPH_TTL_MS = 2 * 60 * 60 * 1000;
const PREFETCH_PAIRS = 66;

export function createRouter(options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const endpoints = options.endpoints || OVERPASS_ENDPOINTS;
  const osrmBase = options.osrmBase || OSRM;
  const minGapMs = options.minGapMs ?? 1000;
  const timeoutMs = options.timeoutMs ?? 10000;
  const matrixCache = new Map();
  const pairCache = new Map();
  const graphMemory = new Map();
  let chain = Promise.resolve();
  let lastAt = 0;
  let session = null;

  function pace() {
    const run = chain.then(async () => {
      const wait = Math.max(0, lastAt + minGapMs - Date.now());
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      lastAt = Date.now();
    });
    chain = run.then(() => {}, () => {});
    return run;
  }

  async function network(points, hooks = {}) {
    const onProgress = hooks.onProgress || (() => {});
    const shouldAbort = hooks.shouldAbort || (() => false);
    const straight = haversineReport(points);
    if (points.length < 2) return straight;

    const bbox = coverageBbox(points);
    let osmFailure = bbox.tooBig ? 'area' : null;

    if (!bbox.tooBig) {
      onProgress('Consultando a malha viária…');
      try {
        const graph = await loadGraph(bbox, { onProgress, shouldAbort });
        if (shouldAbort()) return { aborted: true };
        if (graph) {
          hooks.onNetwork?.(graph);
          onProgress('Calculando caminhos na malha…');
          const matrix = await buildRoadMatrix(points, graph, {
            shouldAbort,
            yieldEvery: options.yieldEvery,
            onRoute: hooks.onRoute,
            onProgress: (done, total) => {
              onProgress(`Calculando caminhos na malha… ${done.toLocaleString('pt-BR')} de ${total.toLocaleString('pt-BR')}`);
            },
          });
          if (matrix.aborted || shouldAbort()) return { aborted: true };
          if (matrix.usable) {
            const report = {
              source: 'osm',
              distances: matrix.distances,
              geometries: matrix.geometries,
              partial: matrix.partial,
              farIds: matrix.farIds,
              reason: null,
              aborted: false,
            };
            remember(points, report);
            return report;
          }
          osmFailure = 'sparse';
        } else if (!osmFailure) {
          osmFailure = 'empty';
        }
      } catch (error) {
        if (error?.userAbort || shouldAbort()) return { aborted: true };
        osmFailure = 'overpass';
      }
    }

    onProgress('Consultando o OSRM…');
    try {
      const osrm = await osrmNetwork(points, { onProgress, shouldAbort, straight, onRoute: hooks.onRoute });
      if (osrm?.aborted || shouldAbort()) return { aborted: true };
      if (osrm) {
        const report = { ...osrm, source: 'osrm', reason: osmFailure || 'overpass' };
        remember(points, report);
        return report;
      }
    } catch (error) {
      if (error?.userAbort || shouldAbort()) return { aborted: true };
    }

    const fallback = {
      ...straight,
      reason: osmFailure === 'area' ? 'area-both' : 'both',
    };
    remember(points, fallback);
    return fallback;
  }

  async function ensureGeometry(fromId, toId, hooks = {}) {
    if (!session || session.source !== 'osrm') return null;
    const key = edgeKey(fromId, toId);
    const current = session.geometries[key];
    if (current?.street) return null;
    const from = session.byId.get(fromId);
    const to = session.byId.get(toId);
    if (!from || !to) return null;
    if (hooks.shouldAbort?.()) return null;
      const line = await routeLine(from, to, hooks.shouldAbort);
      if (!line) return null;
    const spec = {
      coordinates: line,
      fromId,
      toId,
      street: true,
    };
    session.geometries[key] = spec;
    return spec;
  }

  function remember(points, report) {
    session = {
      source: report.source,
      geometries: report.geometries,
      byId: new Map(points.map((point) => [point.id, point])),
    };
  }

  async function loadGraph(bbox, hooks) {
    const key = bboxKey(bbox);
    if (graphMemory.has(key)) return graphMemory.get(key);
    const stored = readGraphStore()[key];
    if (stored && Date.now() - stored.at < GRAPH_TTL_MS) {
      const unpacked = unpackGraph(stored.pack);
      if (unpacked) {
        graphMemory.set(key, unpacked);
        return unpacked;
      }
    }
    const elements = await fetchWays(bbox, hooks.shouldAbort);
    if (hooks.shouldAbort?.()) return null;
    if (!elements) return null;
    const graph = buildRoadGraph(elements);
    if (!graph) return null;
    graphMemory.set(key, graph);
    writeGraphStore(key, graph);
    return graph;
  }

  async function fetchWays(bbox, shouldAbort) {
    const body = `data=${encodeURIComponent(roadQuery(bbox))}`;
    let lastError = null;
    for (const endpoint of endpoints) {
      if (shouldAbort?.()) {
        const abort = new Error('abort');
        abort.name = 'AbortError';
        throw abort;
      }
      try {
        const data = await fetchJson(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body,
        }, timeoutMs, { shouldAbort });
        const remark = typeof data?.remark === 'string' ? data.remark.trim() : '';
        if (!Array.isArray(data?.elements)) {
          lastError = new Error(remark || 'resposta sem elementos');
          continue;
        }
        if (remark && data.elements.length === 0) {
          lastError = new Error(remark);
          continue;
        }
        if (data.elements.length > MAX_WAYS) return null;
        return data.elements;
      } catch (error) {
        if (error?.userAbort) throw error;
        lastError = error;
      }
    }
    throw lastError || new Error('malha indisponível');
  }

  async function osrmNetwork(points, hooks) {
    const canonical = canonicalPoints(points);
    const hash = hashString(`driving|${canonical}`);
    const cached = matrixCache.get(hash);
    let distances;
    let partial = false;
    if (cached?.canonical === canonical) {
      distances = cached.distances;
      partial = cached.partial;
    } else {
      const coords = points.map((point) => `${point.lng.toFixed(5)},${point.lat.toFixed(5)}`).join(';');
      let data;
      try {
        data = await fetchJson(
          `${osrmBase}/table/v1/driving/${coords}?annotations=distance`,
          { headers: { Accept: 'application/json' } },
          timeoutMs,
          { pace: true, shouldAbort: hooks.shouldAbort },
        );
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        return null;
      }
      if (hooks.shouldAbort?.()) return { aborted: true };
      if (data.code !== 'Ok' || !Array.isArray(data.distances)) return null;
      const built = distancesFromTable(points, data.distances, hooks.straight.distances);
      if (!built) return null;
      distances = built.distances;
      partial = built.partial;
      const entry = { canonical, distances, partial };
      matrixCache.set(hash, entry);
    }

    const geometries = straightGeometries(points);
    const pairs = pairList(points);
    const prefetch = Math.min(pairs.length, PREFETCH_PAIRS);
    for (let index = 0; index < prefetch; index += 1) {
      if (hooks.shouldAbort?.()) return { aborted: true };
      const [from, to] = pairs[index];
      hooks.onProgress?.(`Geometria das ruas… ${(index + 1).toLocaleString('pt-BR')} de ${prefetch.toLocaleString('pt-BR')}`);
      const line = await routeLine(from, to, hooks.shouldAbort);
      if (!line) {
        partial = true;
        continue;
      }
      const key = edgeKey(from.id, to.id);
      geometries[key] = {
        coordinates: line,
        fromId: from.id,
        toId: to.id,
        street: true,
      };
      hooks.onRoute?.(line);
    }
    if (prefetch < pairs.length) partial = true;
    return {
      distances,
      geometries,
      partial,
      farIds: [],
      aborted: false,
    };
  }

  async function routeLine(from, to, shouldAbort) {
    const canonicalFrom = from.id < to.id ? from : to;
    const canonicalTo = from.id < to.id ? to : from;
    const coords = `${canonicalFrom.lng.toFixed(5)},${canonicalFrom.lat.toFixed(5)};${canonicalTo.lng.toFixed(5)},${canonicalTo.lat.toFixed(5)}`;
    const hash = hashString(`pair|${coords}`);
    if (pairCache.has(hash)) return orient(pairCache.get(hash), canonicalFrom, from);
    const stored = sessionGet(`${PAIR_STORAGE}:${hash}`);
    if (stored?.coords === coords && Array.isArray(stored.coordinates) && stored.coordinates.length >= 2) {
      pairCache.set(hash, stored.coordinates);
      return orient(stored.coordinates, canonicalFrom, from);
    }
    try {
      const data = await fetchJson(
        `${osrmBase}/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=false`,
        { headers: { Accept: 'application/json' } },
        timeoutMs,
        { pace: true, shouldAbort },
      );
      const geometry = data.routes?.[0]?.geometry;
      if (!geometry || geometry.type !== 'LineString' || !Array.isArray(geometry.coordinates) || geometry.coordinates.length < 2) {
        return null;
      }
      pairCache.set(hash, geometry.coordinates);
      sessionSet(`${PAIR_STORAGE}:${hash}`, { coords, coordinates: geometry.coordinates });
      return orient(geometry.coordinates, canonicalFrom, from);
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      return null;
    }
  }

  async function fetchJson(url, init, timeout, extra = {}) {
    if (extra.pace) await pace();
    const controller = new AbortController();
    let userAborted = false;
    const timer = setTimeout(() => controller.abort(), timeout);
    const watch = setInterval(() => {
      if (extra.shouldAbort?.()) {
        userAborted = true;
        controller.abort();
      }
    }, 150);
    try {
      const response = await fetchImpl(url, { ...init, signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      if (userAborted || extra.shouldAbort?.()) {
        const abort = new Error('abort');
        abort.name = 'AbortError';
        abort.userAbort = true;
        throw abort;
      }
      if (error?.name === 'AbortError') {
        const timeoutError = new Error('timeout');
        timeoutError.code = 'timeout';
        throw timeoutError;
      }
      throw error;
    } finally {
      clearTimeout(timer);
      clearInterval(watch);
    }
  }

  function forget() {
    session = null;
  }

  return { network, ensureGeometry, forget };
}

export function haversineReport(points) {
  return {
    source: 'haversine',
    distances: buildHaversineMatrix(points),
    geometries: straightGeometries(points),
    partial: false,
    farIds: [],
    reason: null,
    aborted: false,
  };
}

function straightGeometries(points) {
  const geometries = {};
  for (let index = 0; index < points.length; index += 1) {
    for (let other = index + 1; other < points.length; other += 1) {
      const left = points[index];
      const right = points[other];
      const from = left.id < right.id ? left : right;
      const to = left.id < right.id ? right : left;
      geometries[edgeKey(from.id, to.id)] = {
        coordinates: [[from.lng, from.lat], [to.lng, to.lat]],
        fromId: from.id,
        toId: to.id,
        street: false,
      };
    }
  }
  return geometries;
}

function pairList(points) {
  const pairs = [];
  for (let index = 0; index < points.length; index += 1) {
    for (let other = index + 1; other < points.length; other += 1) {
      const left = points[index];
      const right = points[other];
      const from = left.id < right.id ? left : right;
      const to = left.id < right.id ? right : left;
      pairs.push([from, to]);
    }
  }
  return pairs;
}

function distancesFromTable(points, table, fallback) {
  const distances = {};
  let missing = 0;
  let total = 0;
  for (let index = 0; index < points.length; index += 1) {
    for (let other = index + 1; other < points.length; other += 1) {
      total += 1;
      const key = edgeKey(points[index].id, points[other].id);
      const pair = pairKm(table, index, other, fallback[key]);
      distances[key] = pair.km;
      if (pair.missing) missing += 1;
    }
  }
  if (total === 0 || missing === total) return null;
  return { distances, partial: missing > 0 };
}

function pairKm(table, index, other, fallback) {
  const forward = table[index]?.[other];
  const back = table[other]?.[index];
  const values = [forward, back].filter((value) => Number.isFinite(value) && value >= 0);
  if (!values.length) return { km: fallback, missing: true };
  const meters = values.reduce((sum, value) => sum + value, 0) / values.length;
  return { km: Math.max(meters / 1000, 0.0001), missing: false };
}

function orient(coordinates, canonicalFrom, requestedFrom) {
  if (requestedFrom.id === canonicalFrom.id) return coordinates;
  return coordinates.slice().reverse();
}

function canonicalPoints(points) {
  return points
    .map((point) => `${point.id}:${point.lng.toFixed(5)}:${point.lat.toFixed(5)}`)
    .sort()
    .join('|');
}

function hashString(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

function readGraphStore() {
  try {
    const raw = localStorage.getItem(GRAPH_STORAGE);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeGraphStore(key, graph) {
  try {
    const store = readGraphStore();
    store[key] = { at: Date.now(), pack: packGraph(graph) };
    const entries = Object.entries(store)
      .filter(([, entry]) => entry?.pack)
      .sort((left, right) => right[1].at - left[1].at)
      .slice(0, 8);
    localStorage.setItem(GRAPH_STORAGE, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* cota ou ambiente sem localStorage */
  }
}

function sessionGet(key) {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function sessionSet(key, value) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* cota da sessão */
  }
}
