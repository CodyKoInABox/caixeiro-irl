import { haversineKm } from './geo.js';

export const POI_CATEGORIES = [
  { id: 'cafe', label: 'Cafés', filter: '["amenity"="cafe"]', unnamed: 'Café sem nome' },
  { id: 'school', label: 'Escolas', filter: '["amenity"="school"]', unnamed: 'Escola sem nome' },
  { id: 'museum', label: 'Museus', filter: '["tourism"="museum"]', unnamed: 'Museu sem nome' },
  { id: 'restaurant', label: 'Restaurantes', filter: '["amenity"="restaurant"]', unnamed: 'Restaurante sem nome' },
  { id: 'library', label: 'Bibliotecas', filter: '["amenity"="library"]', unnamed: 'Biblioteca sem nome' },
  { id: 'hospital', label: 'Hospitais', filter: '["amenity"="hospital"]', unnamed: 'Hospital sem nome' },
];

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

const MAX_SIDE_KM = 50;
const TTL_MS = 30 * 60 * 1000;
const STORAGE_KEY = 'caixeiro-irl-overpass-v1';
const MAX_ENTRIES = 24;

const memory = new Map();
let endpointCursor = 0;

export class OverpassError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'OverpassError';
    this.code = code;
  }
}

function sideKm(bounds) {
  const south = bounds.getSouth();
  const north = bounds.getNorth();
  const west = bounds.getWest();
  const east = bounds.getEast();
  if (!(east >= west)) return Infinity;
  const height = haversineKm({ lat: south, lng: west }, { lat: north, lng: west });
  const width = haversineKm({ lat: south, lng: west }, { lat: south, lng: east });
  return Math.max(height, width);
}

function cacheKey(categoryId, bounds) {
  const box = [bounds.getSouth(), bounds.getWest(), bounds.getNorth(), bounds.getEast()]
    .map((value) => value.toFixed(3))
    .join(',');
  return `${categoryId}:${box}`;
}

function readStore() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeStore(store) {
  try {
    const entries = Object.entries(store)
      .filter(([, entry]) => entry && Array.isArray(entry.pois))
      .sort((left, right) => right[1].at - left[1].at)
      .slice(0, MAX_ENTRIES);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* modo privado ou cota cheia */
  }
}

function cachedPois(key) {
  const now = Date.now();
  const hit = memory.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.pois;
  const stored = readStore()[key];
  if (stored && now - stored.at < TTL_MS && Array.isArray(stored.pois)) {
    memory.set(key, stored);
    return stored.pois;
  }
  return null;
}

function remember(key, pois) {
  const entry = { at: Date.now(), pois };
  memory.set(key, entry);
  const store = readStore();
  store[key] = entry;
  writeStore(store);
}

function buildQuery(filter, bounds) {
  const south = bounds.getSouth().toFixed(5);
  const west = bounds.getWest().toFixed(5);
  const north = bounds.getNorth().toFixed(5);
  const east = bounds.getEast().toFixed(5);
  return `[out:json][timeout:12];
(
  node${filter}(${south},${west},${north},${east});
  way${filter}(${south},${west},${north},${east});
);
out center 25;`;
}

function parseElements(elements, category) {
  const pois = [];
  const seen = new Set();
  for (const element of elements || []) {
    const lat = element.lat ?? element.center?.lat;
    const lng = element.lon ?? element.center?.lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const kind = element.type === 'way' ? 'w' : element.type === 'relation' ? 'r' : 'n';
    const id = `poi${kind}${element.id}`;
    if (!/^[A-Za-z0-9]+$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const named = element.tags?.name?.trim();
    pois.push({
      id,
      name: named || category.unnamed,
      lng,
      lat,
      category: category.id,
    });
    if (pois.length >= 25) break;
  }
  return pois;
}

export function createOverpass() {
  return {
    async search(categoryId, bounds) {
      const category = POI_CATEGORIES.find((item) => item.id === categoryId) || POI_CATEGORIES[0];
      if (!bounds || sideKm(bounds) > MAX_SIDE_KM) {
        throw new OverpassError('bbox', 'área grande demais');
      }
      const key = cacheKey(category.id, bounds);
      const hit = cachedPois(key);
      if (hit) return hit;

      const endpoint = ENDPOINTS[endpointCursor % ENDPOINTS.length];
      endpointCursor += 1;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            // Sem parâmetros no tipo: a requisição continua simples e não dispara preflight.
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: `data=${encodeURIComponent(buildQuery(category.filter, bounds))}`,
          signal: controller.signal,
        });
        if (!response.ok) throw new OverpassError('network', `HTTP ${response.status}`);
        const data = await response.json();
        const pois = parseElements(data.elements, category);
        remember(key, pois);
        return pois;
      } catch (error) {
        if (error instanceof OverpassError) throw error;
        const code = error?.name === 'AbortError' ? 'timeout' : 'network';
        throw new OverpassError(code, 'consulta falhou');
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
