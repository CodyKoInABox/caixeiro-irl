/** Distâncias em quilômetros e chaves de aresta para ids opacos. */

export const EARTH_RADIUS_KM = 6371;

/** Vista inicial: centro de Manhattan. */
export const DEFAULT_VIEW = Object.freeze({
  lng: -73.9855,
  lat: 40.758,
  zoom: 12,
});

const OPAQUE_ID = /^[A-Za-z0-9]+$/;

/**
 * Chave não direcionada. Os ids não levam hífen; a ordem lexicográfica
 * torna a chave estável nos dois sentidos.
 */
export function edgeKey(idA, idB) {
  if (typeof idA !== 'string' || typeof idB !== 'string' || !OPAQUE_ID.test(idA) || !OPAQUE_ID.test(idB)) {
    throw new TypeError('ids opacos devem ser strings alfanuméricas, sem hífen');
  }
  if (idA === idB) {
    throw new Error('aresta exige dois ids diferentes');
  }
  return idA < idB ? `${idA}|${idB}` : `${idB}|${idA}`;
}

export function haversineKm(a, b) {
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function buildHaversineMatrix(points) {
  const distances = {};
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const km = haversineKm(points[i], points[j]);
      distances[edgeKey(points[i].id, points[j].id)] = Math.max(km, 0.0001);
    }
  }
  return distances;
}

export function maxSpanKm(points) {
  let max = 0;
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      max = Math.max(max, haversineKm(points[i], points[j]));
    }
  }
  return max;
}

export function formatKm(value) {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('pt-BR', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 2,
  });
}

function toRad(degrees) {
  return (degrees * Math.PI) / 180;
}
