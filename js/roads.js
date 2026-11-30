/**
 * Malha viária: vias de veículo do OSM viram um grafo direcionado.
 * Nós são interseções (e vértices de forma, até a contração).
 * Arestas guardam o comprimento em metros e a polilinha lng/lat.
 */
import { shortestPath } from './astar.js';
import { edgeKey, haversineKm } from './geo.js';

export const HIGHWAY_ALT = 'motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link';
export const VEHICLE_HIGHWAY = new RegExp(`^(${HIGHWAY_ALT})$`);

/** Lado máximo da consulta, em metros, já com a margem de encaixe. */
export const MAX_SIDE_M = 3200;
export const MAX_RAW_NODES = 20000;
export const MAX_NODES = 12000;
export const MAX_WAYS = 8000;
export const SNAP_WARN_M = 180;
export const SNAP_MAX_M = 420;
const PAD_M = 220;
const CELL = 0.0012;

export function coverageBbox(points, padM = PAD_M) {
  let south = Infinity;
  let north = -Infinity;
  let west = Infinity;
  let east = -Infinity;
  for (const point of points) {
    south = Math.min(south, point.lat);
    north = Math.max(north, point.lat);
    west = Math.min(west, point.lng);
    east = Math.max(east, point.lng);
  }
  const midLat = (south + north) / 2;
  const latPad = padM / 110540;
  const lngScale = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));
  const lngPad = padM / (111320 * lngScale);
  south -= latPad;
  north += latPad;
  west -= lngPad;
  east += lngPad;
  const height = haversineKm({ lat: south, lng: west }, { lat: north, lng: west }) * 1000;
  const width = haversineKm({ lat: south, lng: west }, { lat: south, lng: east }) * 1000;
  const sideM = Math.max(height, width);
  return {
    south,
    west,
    north,
    east,
    sideM,
    tooBig: !(sideM <= MAX_SIDE_M),
  };
}

export function bboxKey(bbox) {
  return [bbox.south, bbox.west, bbox.north, bbox.east].map((value) => value.toFixed(3)).join(',');
}

export function roadQuery(bbox) {
  const south = bbox.south.toFixed(5);
  const west = bbox.west.toFixed(5);
  const north = bbox.north.toFixed(5);
  const east = bbox.east.toFixed(5);
  return `[out:json][timeout:25];
way["highway"~"^(${HIGHWAY_ALT})$"]["access"!~"^(private|no)$"](${south},${west},${north},${east});
out geom;`;
}

/**
 * Sentido de circulação. Mão única explícita, rotatória e motorway
 * (mão única no OSM, salvo oneway=no) seguem um sentido só.
 */
export function wayDirection(tags = {}) {
  const oneway = String(tags.oneway ?? '').toLowerCase();
  if (oneway === 'yes' || oneway === '1' || oneway === 'true') return 'forward';
  if (oneway === '-1' || oneway === 'reverse') return 'backward';
  if (oneway === 'no') return 'both';
  const junction = String(tags.junction ?? '').toLowerCase();
  if (junction === 'roundabout' || junction === 'circular') return 'forward';
  const highway = tags.highway;
  if (highway === 'motorway' || highway === 'motorway_link') return 'forward';
  return 'both';
}

export function buildRoadGraph(elements, options = {}) {
  const nodes = new Map();
  const adj = new Map();
  const contract = options.contract !== false;

  for (const element of elements || []) {
    if (!element || element.type !== 'way') continue;
    const tags = element.tags || {};
    if (!VEHICLE_HIGHWAY.test(tags.highway || '')) continue;
    if (blocked(tags)) continue;
    const geometry = element.geometry;
    const refs = element.nodes;
    if (!Array.isArray(geometry) || geometry.length < 2) continue;
    if (!Array.isArray(refs) || refs.length !== geometry.length) continue;
    const ids = [];
    let valid = true;
    for (let index = 0; index < geometry.length; index += 1) {
      const lat = Number(geometry[index].lat);
      const lng = Number(geometry[index].lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        valid = false;
        break;
      }
      const id = String(refs[index]);
      ids.push(id);
      if (!nodes.has(id)) nodes.set(id, { id, lng, lat });
    }
    if (!valid) continue;
    if (nodes.size > MAX_RAW_NODES) return null;
    const direction = wayDirection(tags);
    for (let index = 0; index < ids.length - 1; index += 1) {
      const fromId = ids[index];
      const toId = ids[index + 1];
      if (fromId === toId) continue;
      const from = nodes.get(fromId);
      const to = nodes.get(toId);
      const coordinates = [[from.lng, from.lat], [to.lng, to.lat]];
      const meters = Math.max(haversineKm(from, to) * 1000, 0);
      if (direction !== 'backward') addArc(adj, fromId, toId, meters, coordinates);
      if (direction !== 'forward') addArc(adj, toId, fromId, meters, [[to.lng, to.lat], [from.lng, from.lat]]);
    }
  }

  if (nodes.size === 0 || adj.size === 0) return null;
  const graph = { nodes, adj };
  if (contract) contractGraph(graph);
  if (graph.nodes.size > MAX_NODES || graph.nodes.size === 0 || graph.adj.size === 0) return null;
  return graph;
}

/** Polilinhas de cada trecho, uma vez por par de nós, para desenhar a rede. */
export function graphLines(graph) {
  const lines = [];
  const seen = new Set();
  for (const [from, list] of graph.adj) {
    for (const arc of list) {
      const key = from < arc.to ? `${from}|${arc.to}` : `${arc.to}|${from}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (arc.coordinates?.length >= 2) lines.push(arc.coordinates);
    }
  }
  return lines;
}

export function contractGraph(graph) {
  let guard = graph.nodes.size;
  while (guard > 0) {
    guard -= 1;
    const incoming = indexIncoming(graph.adj);
    let did = false;
    for (const id of graph.nodes.keys()) {
      if (contractOne(graph, incoming, id)) {
        did = true;
        break;
      }
    }
    if (!did) break;
  }
  return graph;
}

export function packGraph(graph) {
  const ids = [...graph.nodes.keys()];
  const index = new Map(ids.map((id, position) => [id, position]));
  const nodes = ids.map((id) => {
    const node = graph.nodes.get(id);
    return [id, node.lng, node.lat];
  });
  const arcs = [];
  for (const [from, list] of graph.adj) {
    const fromIndex = index.get(from);
    for (const arc of list) {
      const toIndex = index.get(arc.to);
      if (toIndex === undefined) continue;
      const flat = [];
      for (const pair of arc.coordinates) flat.push(pair[0], pair[1]);
      arcs.push([fromIndex, toIndex, arc.meters, flat]);
    }
  }
  return { nodes, arcs };
}

export function unpackGraph(pack) {
  if (!pack || !Array.isArray(pack.nodes) || !Array.isArray(pack.arcs)) return null;
  const nodes = new Map();
  const adj = new Map();
  for (const entry of pack.nodes) {
    const [id, lng, lat] = entry;
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    nodes.set(String(id), { id: String(id), lng, lat });
  }
  for (const arc of pack.arcs) {
    const [fromIndex, toIndex, meters, flat] = arc;
    const from = pack.nodes[fromIndex]?.[0];
    const to = pack.nodes[toIndex]?.[0];
    if (from === undefined || to === undefined || !Number.isFinite(meters) || !Array.isArray(flat)) return null;
    const coordinates = [];
    for (let index = 0; index < flat.length; index += 2) {
      coordinates.push([flat[index], flat[index + 1]]);
    }
    addArc(adj, String(from), String(to), meters, coordinates);
  }
  if (!nodes.size || !adj.size) return null;
  return { nodes, adj };
}

export function snapPoints(points, graph) {
  const index = spatialIndex(graph);
  return points.map((point) => {
    const nearest = nearestNode(graph, index, point.lng, point.lat);
    return {
      id: point.id,
      nodeId: nearest.nodeId,
      meters: nearest.meters,
      far: nearest.far,
    };
  });
}

export async function buildRoadMatrix(points, graph, options = {}) {
  const snaps = snapPoints(points, graph);
  const snapById = new Map(snaps.map((snap) => [snap.id, snap]));
  const pointById = new Map(points.map((point) => [point.id, point]));
  const distances = {};
  const geometries = {};
  const farIds = [];
  let streetPairs = 0;
  let partial = false;
  const pairs = [];
  for (let index = 0; index < points.length; index += 1) {
    for (let other = index + 1; other < points.length; other += 1) {
      pairs.push([points[index], points[other]]);
    }
  }
  const yieldEvery = options.yieldEvery ?? 3;
  for (let index = 0; index < pairs.length; index += 1) {
    if (options.shouldAbort?.()) return { aborted: true };
    const [left, right] = pairs[index];
    const from = left.id < right.id ? left : right;
    const to = left.id < right.id ? right : left;
    const key = edgeKey(from.id, to.id);
    const linked = linkPair(graph, from, to, snapById, pointById);
    distances[key] = linked.km;
    geometries[key] = linked.geometry;
    if (linked.street) {
      streetPairs += 1;
      options.onRoute?.(linked.geometry.coordinates);
    } else {
      partial = true;
    }
    if (linked.far) {
      if (!farIds.includes(from.id)) farIds.push(from.id);
      if (!farIds.includes(to.id)) farIds.push(to.id);
    }
    const done = index + 1;
    if (done === pairs.length || done % 5 === 0) options.onProgress?.(done, pairs.length);
    if (yieldEvery > 0 && done % yieldEvery === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  for (const snap of snaps) {
    if (snap.far && !farIds.includes(snap.id)) farIds.push(snap.id);
  }
  return {
    aborted: false,
    distances,
    geometries,
    partial,
    farIds,
    usable: streetPairs > 0,
    streetPairs,
  };
}

function linkPair(graph, from, to, snapById, pointById) {
  const straightKm = Math.max(haversineKm(from, to), 0.0001);
  const straight = {
    km: straightKm,
    street: false,
    far: false,
    geometry: {
      coordinates: [[from.lng, from.lat], [to.lng, to.lat]],
      fromId: from.id,
      toId: to.id,
      street: false,
    },
  };
  const snapFrom = snapById.get(from.id);
  const snapTo = snapById.get(to.id);
  if (!snapFrom?.nodeId || !snapTo?.nodeId) {
    straight.far = true;
    return straight;
  }
  const far = !!(snapFrom.far || snapTo.far);
  const forward = directedPath(graph, snapFrom, snapTo, pointById.get(from.id), pointById.get(to.id));
  const backward = directedPath(graph, snapTo, snapFrom, pointById.get(to.id), pointById.get(from.id));
  const lengths = [];
  if (forward) lengths.push(forward.meters);
  if (backward) lengths.push(backward.meters);
  if (!lengths.length) {
    straight.far = far;
    return straight;
  }
  const meters = lengths.reduce((sum, value) => sum + value, 0) / lengths.length;
  let coordinates;
  let alternate = null;
  if (forward && backward && !isReverse(forward.coordinates, backward.coordinates)) {
    coordinates = forward.coordinates;
    alternate = backward.coordinates;
  } else if (forward) {
    coordinates = forward.coordinates;
  } else {
    coordinates = reverseCoordinates(backward.coordinates);
  }
  return {
    km: Math.max(meters / 1000, 0.0001),
    street: true,
    far,
    geometry: {
      coordinates,
      alternate,
      fromId: from.id,
      toId: to.id,
      street: true,
    },
  };
}

function directedPath(graph, fromSnap, toSnap, fromPoint, toPoint) {
  const path = shortestPath(graph, fromSnap.nodeId, toSnap.nodeId);
  if (!path) return null;
  const coordinates = stitch(fromPoint, path.coordinates, toPoint);
  return {
    meters: path.meters + fromSnap.meters + toSnap.meters,
    coordinates,
    nodeIds: path.nodeIds,
  };
}

function stitch(fromPoint, pathCoordinates, toPoint) {
  const coordinates = (pathCoordinates || []).map((pair) => [pair[0], pair[1]]);
  const start = [fromPoint.lng, fromPoint.lat];
  const end = [toPoint.lng, toPoint.lat];
  if (!coordinates.length) return [start, end];
  if (!samePoint(coordinates[0], start)) coordinates.unshift(start);
  if (!samePoint(coordinates[coordinates.length - 1], end)) coordinates.push(end);
  return coordinates;
}

function isReverse(forward, backward) {
  if (!forward || !backward || forward.length !== backward.length || forward.length === 0) return false;
  for (let index = 0; index < forward.length; index += 1) {
    const left = forward[index];
    const right = backward[backward.length - 1 - index];
    if (!samePoint(left, right)) return false;
  }
  return true;
}

function reverseCoordinates(coordinates) {
  return coordinates.slice().reverse();
}

function samePoint(a, b) {
  return Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7;
}

function spatialIndex(graph) {
  const index = new Map();
  for (const [id, node] of graph.nodes) {
    const key = cellKey(node.lng, node.lat);
    const bucket = index.get(key);
    if (bucket) bucket.push(id);
    else index.set(key, [id]);
  }
  return index;
}

function nearestNode(graph, index, lng, lat) {
  const origin = { lng, lat };
  const cx = Math.floor(lng / CELL);
  const cy = Math.floor(lat / CELL);
  let bestId = null;
  let bestM = Infinity;
  for (let ring = 0; ring <= 8; ring += 1) {
    for (let dx = -ring; dx <= ring; dx += 1) {
      for (let dy = -ring; dy <= ring; dy += 1) {
        if (ring > 0 && Math.abs(dx) !== ring && Math.abs(dy) !== ring) continue;
        const bucket = index.get(`${cx + dx}:${cy + dy}`);
        if (!bucket) continue;
        for (const id of bucket) {
          const node = graph.nodes.get(id);
          const meters = haversineKm(origin, node) * 1000;
          if (meters < bestM) {
            bestM = meters;
            bestId = id;
          }
        }
      }
    }
    if (bestId && bestM < ring * 90) break;
  }
  if (!bestId || bestM > SNAP_MAX_M) {
    return { nodeId: null, meters: bestM, far: true };
  }
  return { nodeId: bestId, meters: bestM, far: bestM > SNAP_WARN_M };
}

function cellKey(lng, lat) {
  return `${Math.floor(lng / CELL)}:${Math.floor(lat / CELL)}`;
}

function blocked(tags) {
  const access = String(tags.access || '').toLowerCase();
  if (access === 'private' || access === 'no') return true;
  const motor = String(tags.motor_vehicle || tags.motorcar || '').toLowerCase();
  return motor === 'no' || motor === 'private';
}

function addArc(adj, from, to, meters, coordinates) {
  const list = adj.get(from) || [];
  const existing = list.find((arc) => arc.to === to);
  if (existing) {
    if (meters < existing.meters) {
      existing.meters = meters;
      existing.coordinates = coordinates;
    }
    adj.set(from, list);
    return;
  }
  list.push({ to, meters, coordinates });
  adj.set(from, list);
}

function removeArc(adj, from, to) {
  const list = adj.get(from);
  if (!list) return;
  const next = list.filter((arc) => arc.to !== to);
  if (next.length) adj.set(from, next);
  else adj.delete(from);
}

function indexIncoming(adj) {
  const incoming = new Map();
  for (const [from, list] of adj) {
    for (const arc of list) {
      const bucket = incoming.get(arc.to) || [];
      bucket.push({ from, meters: arc.meters, coordinates: arc.coordinates });
      incoming.set(arc.to, bucket);
    }
  }
  return incoming;
}

function contractOne(graph, incoming, id) {
  const outs = graph.adj.get(id) || [];
  const ins = incoming.get(id) || [];
  if (outs.length === 1 && ins.length === 1) {
    const out = outs[0];
    const inn = ins[0];
    if (inn.from === out.to || inn.from === id || out.to === id) return false;
    const coordinates = concatCoordinates(inn.coordinates, out.coordinates);
    removeArc(graph.adj, inn.from, id);
    graph.adj.delete(id);
    graph.nodes.delete(id);
    addArc(graph.adj, inn.from, out.to, inn.meters + out.meters, coordinates);
    return true;
  }
  if (outs.length !== 2 || ins.length !== 2) return false;
  const neighbors = [...new Set(outs.map((arc) => arc.to))];
  if (neighbors.length !== 2) return false;
  const [left, right] = neighbors;
  const inbound = new Set(ins.map((arc) => arc.from));
  if (inbound.size !== 2 || !inbound.has(left) || !inbound.has(right)) return false;
  const inLeft = ins.find((arc) => arc.from === left);
  const inRight = ins.find((arc) => arc.from === right);
  const outLeft = outs.find((arc) => arc.to === left);
  const outRight = outs.find((arc) => arc.to === right);
  if (!inLeft || !inRight || !outLeft || !outRight) return false;
  const forward = concatCoordinates(inLeft.coordinates, outRight.coordinates);
  const backward = concatCoordinates(inRight.coordinates, outLeft.coordinates);
  removeArc(graph.adj, left, id);
  removeArc(graph.adj, right, id);
  graph.adj.delete(id);
  graph.nodes.delete(id);
  addArc(graph.adj, left, right, inLeft.meters + outRight.meters, forward);
  addArc(graph.adj, right, left, inRight.meters + outLeft.meters, backward);
  return true;
}

function concatCoordinates(left, right) {
  if (!left?.length) return (right || []).slice();
  if (!right?.length) return left.slice();
  if (samePoint(left[left.length - 1], right[0])) return left.concat(right.slice(1));
  return left.concat(right);
}
