/**
 * Malha viária: vias de veículo do OSM viram um grafo direcionado.
 * Nós são interseções (e vértices de forma, até a contração).
 * Arestas guardam o comprimento em metros e a polilinha lng/lat.
 */
import { forgetCompiledGraph, shortestPath } from './astar.js';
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

/**
 * Junta trechos sem escolha de desvio. A ordem é a do algoritmo ingênuo:
 * em cada passo sai o nó mais antigo (ordem de inserção) que ainda pode
 * ser contraído. O índice de entradas é incremental e os candidatos ficam
 * num heap por essa ordem, senão cada nó removido reconstruía o índice e
 * varria o mapa inteiro.
 */
export function contractGraph(graph) {
  forgetCompiledGraph(graph);
  const incoming = new Map();
  for (const [from, list] of graph.adj) {
    for (let index = 0; index < list.length; index += 1) {
      const arc = list[index];
      let bucket = incoming.get(arc.to);
      if (!bucket) {
        bucket = [];
        incoming.set(arc.to, bucket);
      }
      bucket.push({ from, arc });
    }
  }

  const order = [];
  const indexOf = new Map();
  for (const id of graph.nodes.keys()) {
    indexOf.set(id, order.length);
    order.push(id);
  }

  const inHeap = new Uint8Array(order.length);
  const heap = [];

  function heapPush(nodeIndex) {
    let cursor = heap.length;
    heap.push(nodeIndex);
    while (cursor > 0) {
      const parent = (cursor - 1) >> 1;
      if (heap[parent] <= heap[cursor]) break;
      const swap = heap[parent];
      heap[parent] = heap[cursor];
      heap[cursor] = swap;
      cursor = parent;
    }
  }

  function heapPop() {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length && last !== undefined) {
      heap[0] = last;
      let cursor = 0;
      const length = heap.length;
      while (true) {
        let smallest = cursor;
        const left = cursor * 2 + 1;
        const right = left + 1;
        if (left < length && heap[left] < heap[smallest]) smallest = left;
        if (right < length && heap[right] < heap[smallest]) smallest = right;
        if (smallest === cursor) break;
        const swap = heap[smallest];
        heap[smallest] = heap[cursor];
        heap[cursor] = swap;
        cursor = smallest;
      }
    }
    return top;
  }

  function consider(id) {
    if (!graph.nodes.has(id)) return;
    const nodeIndex = indexOf.get(id);
    if (nodeIndex === undefined || inHeap[nodeIndex]) return;
    if (!mightContract(graph, incoming, id)) return;
    inHeap[nodeIndex] = 1;
    heapPush(nodeIndex);
  }

  for (let nodeIndex = 0; nodeIndex < order.length; nodeIndex += 1) {
    if (!mightContract(graph, incoming, order[nodeIndex])) continue;
    inHeap[nodeIndex] = 1;
    heapPush(nodeIndex);
  }

  while (heap.length) {
    const nodeIndex = heapPop();
    inHeap[nodeIndex] = 0;
    const id = order[nodeIndex];
    if (!graph.nodes.has(id)) continue;
    const affected = contractOne(graph, incoming, id);
    if (!affected) continue;
    for (let index = 0; index < affected.length; index += 1) consider(affected[index]);
  }

  flattenRopes(graph);
  forgetCompiledGraph(graph);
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
  // Cede o fio para o mapa pintar, mas no máximo umas 60 vezes por segundo.
  // Ceder a cada par, com o temporizador do navegador, custava mais que o A*.
  const yieldSliceMs = options.yieldSliceMs ?? 16;
  let yieldedAt = performance.now();
  const pathCache = sharedSnap(snaps) ? new Map() : null;
  for (let index = 0; index < pairs.length; index += 1) {
    if (options.shouldAbort?.()) return { aborted: true };
    const [left, right] = pairs[index];
    const from = left.id < right.id ? left : right;
    const to = left.id < right.id ? right : left;
    const key = edgeKey(from.id, to.id);
    const linked = linkPair(graph, from, to, snapById, pointById, pathCache);
    if (linked.street) {
      distances[key] = linked.km;
      geometries[key] = linked.geometry;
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
      const now = performance.now();
      if (now - yieldedAt >= yieldSliceMs) {
        yieldedAt = now;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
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

/**
 * Caminho pela malha entre dois pontos. Sem caminho nos dois sentidos,
 * o par fica de fora: não há distância de rua e nada é desenhado.
 */
function linkPair(graph, from, to, snapById, pointById, pathCache) {
  const snapFrom = snapById.get(from.id);
  const snapTo = snapById.get(to.id);
  if (!snapFrom?.nodeId || !snapTo?.nodeId) {
    return { street: false, far: true };
  }
  const far = !!(snapFrom.far || snapTo.far);
  const forward = directedPath(graph, snapFrom, snapTo, pointById.get(from.id), pointById.get(to.id), pathCache);
  const backward = directedPath(graph, snapTo, snapFrom, pointById.get(to.id), pointById.get(from.id), pathCache);
  const lengths = [];
  if (forward) lengths.push(forward.meters);
  if (backward) lengths.push(backward.meters);
  if (!lengths.length) {
    return { street: false, far };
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

function sharedSnap(snaps) {
  const seen = new Set();
  for (let index = 0; index < snaps.length; index += 1) {
    const nodeId = snaps[index].nodeId;
    if (!nodeId) continue;
    if (seen.has(nodeId)) return true;
    seen.add(nodeId);
  }
  return false;
}

function cachedPath(cache, graph, fromId, toId) {
  if (!cache) return shortestPath(graph, fromId, toId);
  let row = cache.get(fromId);
  if (!row) {
    row = new Map();
    cache.set(fromId, row);
  }
  if (row.has(toId)) return row.get(toId);
  const path = shortestPath(graph, fromId, toId);
  row.set(toId, path);
  return path;
}

function directedPath(graph, fromSnap, toSnap, fromPoint, toPoint, pathCache) {
  const path = cachedPath(pathCache, graph, fromSnap.nodeId, toSnap.nodeId);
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

function mightContract(graph, incoming, id) {
  const outs = graph.adj.get(id);
  const ins = incoming.get(id);
  const outCount = outs ? outs.length : 0;
  const inCount = ins ? ins.length : 0;
  return (outCount === 1 && inCount === 1) || (outCount === 2 && inCount === 2);
}

function contractOne(graph, incoming, id) {
  const outs = graph.adj.get(id) || [];
  const ins = incoming.get(id) || [];
  if (outs.length === 1 && ins.length === 1) {
    const out = outs[0];
    const inn = ins[0];
    if (inn.from === out.to || inn.from === id || out.to === id) return null;
    const coordinates = concatRope(inn.arc.coordinates, out.coordinates);
    const meters = inn.arc.meters + out.meters;
    removeArc(graph.adj, inn.from, id);
    unlinkIncoming(incoming, id, inn.from);
    unlinkIncoming(incoming, out.to, id);
    graph.adj.delete(id);
    graph.nodes.delete(id);
    incoming.delete(id);
    addArcTracked(graph.adj, incoming, inn.from, out.to, meters, coordinates);
    return [inn.from, out.to];
  }
  if (outs.length !== 2 || ins.length !== 2) return null;
  const left = outs[0].to;
  const right = outs[1].to;
  if (left === right) return null;
  let inLeft = null;
  let inRight = null;
  for (let index = 0; index < ins.length; index += 1) {
    const entry = ins[index];
    if (entry.from === left && !inLeft) inLeft = entry;
    else if (entry.from === right && !inRight) inRight = entry;
  }
  if (!inLeft || !inRight) return null;
  const outLeft = outs[0];
  const outRight = outs[1];
  const forward = concatRope(inLeft.arc.coordinates, outRight.coordinates);
  const backward = concatRope(inRight.arc.coordinates, outLeft.coordinates);
  removeArc(graph.adj, left, id);
  unlinkIncoming(incoming, id, left);
  removeArc(graph.adj, right, id);
  unlinkIncoming(incoming, id, right);
  unlinkIncoming(incoming, left, id);
  unlinkIncoming(incoming, right, id);
  graph.adj.delete(id);
  graph.nodes.delete(id);
  incoming.delete(id);
  addArcTracked(graph.adj, incoming, left, right, inLeft.arc.meters + outRight.meters, forward);
  addArcTracked(graph.adj, incoming, right, left, inRight.arc.meters + outLeft.meters, backward);
  return [left, right];
}

function addArcTracked(adj, incoming, from, to, meters, coordinates) {
  addArc(adj, from, to, meters, coordinates);
  const list = adj.get(from);
  if (!list) return;
  let arc = null;
  for (let index = 0; index < list.length; index += 1) {
    if (list[index].to === to) {
      arc = list[index];
      break;
    }
  }
  if (!arc) return;
  let bucket = incoming.get(to);
  if (!bucket) {
    bucket = [];
    incoming.set(to, bucket);
  }
  for (let index = 0; index < bucket.length; index += 1) {
    if (bucket[index].from === from) {
      bucket[index].arc = arc;
      return;
    }
  }
  bucket.push({ from, arc });
}

function unlinkIncoming(incoming, to, from) {
  const bucket = incoming.get(to);
  if (!bucket) return;
  const kept = [];
  for (let index = 0; index < bucket.length; index += 1) {
    if (bucket[index].from !== from) kept.push(bucket[index]);
  }
  if (kept.length) incoming.set(to, kept);
  else incoming.delete(to);
}

const EMPTY_ROPE = { kind: 'leaf', pts: [], from: 0, to: 0, head: null, tail: null, len: 0 };

function asRope(value) {
  if (!value) return EMPTY_ROPE;
  if (value.kind === 'leaf' || value.kind === 'link') return value;
  const len = value.length || 0;
  if (!len) return EMPTY_ROPE;
  return {
    kind: 'leaf',
    pts: value,
    from: 0,
    to: len,
    head: value[0],
    tail: value[len - 1],
    len,
  };
}

/** Concatenação em O(1). O achatamento no fim reproduz o concat de arrays. */
function concatRope(left, right) {
  const head = asRope(left);
  const tail = asRope(right);
  if (!head.len) return tail.len ? tail : head;
  if (!tail.len) return head;
  if (samePoint(head.tail, tail.head)) {
    if (tail.len === 1) return head;
    return {
      kind: 'link',
      left: head,
      right: tail,
      skip: 1,
      head: head.head,
      tail: tail.tail,
      len: head.len + tail.len - 1,
    };
  }
  return {
    kind: 'link',
    left: head,
    right: tail,
    skip: 0,
    head: head.head,
    tail: tail.tail,
    len: head.len + tail.len,
  };
}

function flattenRope(node) {
  if (!node || !node.len) return [];
  const out = [];
  const stack = [{ node, skip: 0 }];
  while (stack.length) {
    const current = stack.pop();
    const item = current.node;
    const skip = current.skip;
    if (!item || skip >= item.len) continue;
    if (item.kind === 'leaf') {
      const pts = item.pts;
      const end = item.to;
      for (let index = item.from + skip; index < end; index += 1) out.push(pts[index]);
      continue;
    }
    if (skip < item.left.len) {
      stack.push({ node: item.right, skip: item.skip });
      stack.push({ node: item.left, skip });
    } else {
      stack.push({ node: item.right, skip: item.skip + (skip - item.left.len) });
    }
  }
  if (out.length !== node.len) {
    throw new Error(`contração gerou polilinha de ${out.length} pontos, esperado ${node.len}`);
  }
  return out;
}

function flattenRopes(graph) {
  for (const list of graph.adj.values()) {
    for (let index = 0; index < list.length; index += 1) {
      const arc = list[index];
      const coords = arc.coordinates;
      if (coords && (coords.kind === 'leaf' || coords.kind === 'link')) {
        arc.coordinates = flattenRope(coords);
      }
    }
  }
}
