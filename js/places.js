import { haversineKm } from './geo.js';

export const MAX_POINTS = 100;
export const PERF_FROM = 16;

const PHOTON = 'https://photon.komoot.io/api/';

function createPointId() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  let id = 'p';
  for (const byte of bytes) id += alphabet[byte % alphabet.length];
  return id;
}

export function createPoints() {
  let points = [];

  return {
    all() {
      return points.map((point) => ({ ...point }));
    },
    count() {
      return points.length;
    },
    add(partial) {
      if (points.length >= MAX_POINTS) return { ok: false, reason: 'limit' };
      const id = partial.id && /^[A-Za-z0-9]+$/.test(partial.id) ? partial.id : createPointId();
      if (points.some((point) => point.id === id)) return { ok: false, reason: 'duplicate' };
      if (partial.osmKey && points.some((point) => point.osmKey === partial.osmKey)) {
        return { ok: false, reason: 'duplicate' };
      }
      const lng = Number(partial.lng);
      const lat = Number(partial.lat);
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) return { ok: false, reason: 'coord' };
      if (partial.source === 'poi' && points.some((point) => haversineKm(point, { lng, lat }) < 0.035)) {
        return { ok: false, reason: 'near' };
      }
      const point = {
        id,
        name: String(partial.name || 'Ponto').slice(0, 80),
        lng,
        lat,
        source: partial.source || 'click',
        osmKey: partial.osmKey || '',
      };
      points = [...points, point];
      return { ok: true, point };
    },
    remove(id) {
      points = points.filter((point) => point.id !== id);
    },
    move(id, lng, lat) {
      points = points.map((point) => (
        point.id === id ? { ...point, lng: Number(lng), lat: Number(lat) } : point
      ));
    },
    clear() {
      points = [];
    },
    replace(list) {
      points = [];
      for (const item of list) this.add(item);
    },
  };
}

export function randomCoordinates(bounds, count) {
  const south = bounds.getSouth();
  const north = bounds.getNorth();
  const west = bounds.getWest();
  const east = bounds.getEast();
  const latSpan = Math.max(north - south, 0.00001);
  const latPad = latSpan * 0.06;
  const places = [];

  for (let index = 0; index < count; index += 1) {
    const lat = south + latPad + Math.random() * Math.max(latSpan - latPad * 2, 0.00001);
    let lng;
    if (east >= west) {
      const span = Math.max(east - west, 0.00001);
      const pad = span * 0.06;
      lng = west + pad + Math.random() * Math.max(span - pad * 2, 0.00001);
    } else {
      const span = (180 - west) + (east + 180);
      let cursor = Math.random() * span;
      lng = west + cursor;
      if (lng > 180) lng = -180 + (lng - 180);
    }
    places.push({ lng, lat });
  }
  return places;
}

export function createPlaceSearch({ onResults, onError, debounceMs = 400 }) {
  let timer = 0;
  let controller = null;
  let serial = 0;

  async function run(query) {
    controller?.abort();
    const mine = ++serial;
    controller = new AbortController();
    const url = new URL(PHOTON);
    url.searchParams.set('q', query);
    url.searchParams.set('limit', '5');
    // Photon só aceita default, de, en e fr. Sem lang, devolve o nome local.
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (mine !== serial) return;
      const items = [];
      for (const feature of data.features || []) {
        const [lng, lat] = feature.geometry?.coordinates || [];
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
        const props = feature.properties || {};
        const parts = [props.name, props.street, props.city || props.state, props.country]
          .filter(Boolean);
        const label = [...new Set(parts)].join(', ') || 'Lugar';
        items.push({ label, lng, lat });
      }
      onResults(items, query);
    } catch (error) {
      if (error?.name === 'AbortError' || mine !== serial) return;
      onError?.(error);
      onResults([], query);
    }
  }

  return {
    query(text) {
      window.clearTimeout(timer);
      const q = text.trim();
      if (q.length < 3) {
        controller?.abort();
        serial += 1;
        onResults([], q);
        return;
      }
      timer = window.setTimeout(() => run(q), debounceMs);
    },
    submit(text) {
      window.clearTimeout(timer);
      const q = text.trim();
      if (q.length < 3) {
        onResults([], q);
        return false;
      }
      run(q);
      return true;
    },
  };
}

export async function loadPresetCatalog() {
  const manifestUrl = new URL('../data/presets/manifest.json', import.meta.url);
  const response = await fetch(manifestUrl);
  if (!response.ok) throw new Error('manifest');
  const manifest = await response.json();

  return {
    list: manifest,
    async load(id) {
      const entry = manifest.find((item) => item.id === id);
      if (!entry || !/^[a-z0-9-]+\.json$/i.test(entry.file)) {
        throw new Error('preset');
      }
      const url = new URL(`../data/presets/${entry.file}`, import.meta.url);
      const file = await fetch(url);
      if (!file.ok) throw new Error('preset');
      const preset = await file.json();
      const places = (preset.places || []).filter((place) => (
        place && Number.isFinite(Number(place.lng)) && Number.isFinite(Number(place.lat)) && place.name
      )).map((place) => ({
        name: String(place.name),
        lng: Number(place.lng),
        lat: Number(place.lat),
        source: 'preset',
      }));
      return {
        id: preset.id || entry.id,
        name: preset.name || entry.name,
        center: {
          lng: Number(preset.center?.lng),
          lat: Number(preset.center?.lat),
        },
        zoom: Number(preset.zoom) || 12,
        places,
      };
    },
  };
}
