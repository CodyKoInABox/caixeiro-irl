import { buildHaversineMatrix, edgeKey } from './geo.js';

const OSRM = 'https://router.project-osrm.org';
const matrixCache = new Map();
const geometryCache = new Map();

let chain = Promise.resolve();
let lastAt = 0;

function pace() {
  const run = chain.then(async () => {
    const wait = Math.max(0, lastAt + 1000 - Date.now());
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    lastAt = Date.now();
  });
  chain = run.then(() => {}, () => {});
  return run;
}

function hashString(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

function canonicalPoints(points) {
  return points
    .map((point) => `${point.id}:${point.lng.toFixed(5)}:${point.lat.toFixed(5)}`)
    .sort()
    .join('|');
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

async function fetchOsrm(url) {
  await pace();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function pairKm(table, index, other, fallback) {
  const forward = table[index]?.[other];
  const back = table[other]?.[index];
  const values = [forward, back].filter((value) => Number.isFinite(value) && value >= 0);
  if (!values.length) return { km: fallback, missing: true };
  const meters = values.reduce((sum, value) => sum + value, 0) / values.length;
  return { km: Math.max(meters / 1000, 0.0001), missing: false };
}

export function createRouter() {
  return {
    async matrix(points) {
      const fallback = buildHaversineMatrix(points);
      const canonical = canonicalPoints(points);
      const hash = hashString(`driving|${canonical}`);
      const memory = matrixCache.get(hash);
      if (memory?.canonical === canonical) {
        return { distances: memory.distances, fallback: false, partial: memory.partial };
      }
      const stored = sessionGet(`caixeiro-irl-osrm:${hash}`);
      if (stored?.canonical === canonical && stored.distances) {
        matrixCache.set(hash, stored);
        return { distances: stored.distances, fallback: false, partial: !!stored.partial };
      }

      const coords = points.map((point) => `${point.lng.toFixed(5)},${point.lat.toFixed(5)}`).join(';');
      try {
        const data = await fetchOsrm(`${OSRM}/table/v1/driving/${coords}?annotations=distance`);
        if (data.code !== 'Ok' || !Array.isArray(data.distances)) {
          return { distances: fallback, fallback: true, partial: false };
        }
        const distances = {};
        let missing = 0;
        let total = 0;
        for (let index = 0; index < points.length; index += 1) {
          for (let other = index + 1; other < points.length; other += 1) {
            total += 1;
            const key = edgeKey(points[index].id, points[other].id);
            const pair = pairKm(data.distances, index, other, fallback[key]);
            distances[key] = pair.km;
            if (pair.missing) missing += 1;
          }
        }
        if (total === 0 || missing === total) {
          return { distances: fallback, fallback: true, partial: false };
        }
        const partial = missing > 0;
        const entry = { canonical, distances, partial };
        matrixCache.set(hash, entry);
        sessionSet(`caixeiro-irl-osrm:${hash}`, entry);
        return { distances, fallback: false, partial };
      } catch {
        return { distances: fallback, fallback: true, partial: false };
      }
    },

    async geometry(routePoints) {
      if (!routePoints || routePoints.length < 2) return null;
      const canonical = routePoints
        .map((point) => `${point.lng.toFixed(5)},${point.lat.toFixed(5)}`)
        .join(';');
      const hash = hashString(`route|${canonical}`);
      if (geometryCache.has(hash)) return geometryCache.get(hash);
      const stored = sessionGet(`caixeiro-irl-osrm-route:${hash}`);
      if (stored?.canonical === canonical && stored.geometry?.type === 'LineString') {
        geometryCache.set(hash, stored.geometry);
        return stored.geometry;
      }
      try {
        const data = await fetchOsrm(
          `${OSRM}/route/v1/driving/${canonical}?overview=full&geometries=geojson&steps=false`,
        );
        const geometry = data.routes?.[0]?.geometry;
        if (!geometry || geometry.type !== 'LineString' || !Array.isArray(geometry.coordinates)) {
          return null;
        }
        geometryCache.set(hash, geometry);
        sessionSet(`caixeiro-irl-osrm-route:${hash}`, { canonical, geometry });
        return geometry;
      } catch {
        return null;
      }
    },
  };
}
