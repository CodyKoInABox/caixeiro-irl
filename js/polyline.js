/**
 * Comprimento acumulado de uma polilinha e posição ao longo dela.
 * O cálculo do comprimento é feito uma vez; cada quadro só consulta a tabela.
 */
import { haversineKm } from './geo.js';

const LAT_M = 110540;
const LNG_M = 111320;

export function measurePath(coordinates) {
  const cumulative = [0];
  for (let index = 1; index < coordinates.length; index += 1) {
    cumulative.push(cumulative[index - 1] + segmentKm(coordinates[index - 1], coordinates[index]));
  }
  return {
    coordinates,
    cumulative,
    km: cumulative[cumulative.length - 1] || 0,
  };
}

export function reversedPath(path) {
  return measurePath(path.coordinates.slice().reverse());
}

/** t em [0, 1] ao longo do comprimento, não do número de vértices. */
export function pointAlong(path, t) {
  const coords = path.coordinates;
  if (!coords?.length) return [0, 0];
  if (coords.length === 1 || path.km <= 0) return coords[0].slice();
  const clamped = Math.min(1, Math.max(0, t));
  if (clamped === 0) return coords[0].slice();
  if (clamped === 1) return coords[coords.length - 1].slice();
  const target = clamped * path.km;
  let lo = 1;
  let hi = path.cumulative.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (path.cumulative[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  const prev = path.cumulative[lo - 1];
  const span = path.cumulative[lo] - prev;
  const local = span > 0 ? (target - prev) / span : 0;
  const start = coords[lo - 1];
  const end = coords[lo];
  return [
    start[0] + (end[0] - start[0]) * local,
    start[1] + (end[1] - start[1]) * local,
  ];
}

export function distanceToPathMeters(lng, lat, coordinates) {
  if (!coordinates || coordinates.length === 0) return Infinity;
  if (coordinates.length === 1) return haversineMeters(coordinates[0], [lng, lat]);
  let best = Infinity;
  const point = [lng, lat];
  for (let index = 1; index < coordinates.length; index += 1) {
    best = Math.min(best, pointToSegmentMeters(point, coordinates[index - 1], coordinates[index]));
  }
  return best;
}

export function distanceToGeometryMeters(lng, lat, geometry) {
  if (!geometry) return Infinity;
  if (geometry.type === 'LineString') return distanceToPathMeters(lng, lat, geometry.coordinates);
  if (geometry.type === 'MultiLineString') {
    let best = Infinity;
    for (const line of geometry.coordinates || []) {
      best = Math.min(best, distanceToPathMeters(lng, lat, line));
    }
    return best;
  }
  return Infinity;
}

/** Maior afastamento dos vértices internos em relação à corda entre as pontas. */
export function chordDeviationMeters(coordinates) {
  if (!coordinates || coordinates.length < 3) return 0;
  const start = coordinates[0];
  const end = coordinates[coordinates.length - 1];
  let max = 0;
  for (let index = 1; index < coordinates.length - 1; index += 1) {
    max = Math.max(max, pointToSegmentMeters(coordinates[index], start, end));
  }
  return max;
}

export function geometryDeviationMeters(geometry) {
  if (!geometry) return 0;
  if (geometry.type === 'LineString') return chordDeviationMeters(geometry.coordinates);
  if (geometry.type === 'MultiLineString') {
    let max = 0;
    for (const line of geometry.coordinates || []) {
      max = Math.max(max, chordDeviationMeters(line));
    }
    return max;
  }
  return 0;
}

function segmentKm(a, b) {
  return haversineKm({ lng: a[0], lat: a[1] }, { lng: b[0], lat: b[1] });
}

function haversineMeters(a, b) {
  return segmentKm(a, b) * 1000;
}

function metersXY(lng, lat, originLng, originLat) {
  const cos = Math.cos((originLat * Math.PI) / 180);
  return [(lng - originLng) * LNG_M * cos, (lat - originLat) * LAT_M];
}

function pointToSegmentMeters(point, start, end) {
  const originLng = start[0];
  const originLat = start[1];
  const p = metersXY(point[0], point[1], originLng, originLat);
  const q = metersXY(end[0], end[1], originLng, originLat);
  const len2 = q[0] * q[0] + q[1] * q[1];
  let t = 0;
  if (len2 > 0) {
    t = Math.max(0, Math.min(1, (p[0] * q[0] + p[1] * q[1]) / len2));
  }
  const dx = p[0] - q[0] * t;
  const dy = p[1] - q[1] * t;
  return Math.hypot(dx, dy);
}
