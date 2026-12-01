/**
 * A* sobre um grafo direcionado. A heurística padrão é a haversine em metros:
 * admissível porque cada trecho de rua mede pelo menos a linha reta.
 * O heap aceita entradas obsoletas e ignora as que já perderam para um g menor.
 *
 * O grafo é compilado uma vez para índices inteiros. A ordem de expansão e o
 * desempate do heap são os mesmos da versão com Map: f menor ganha e, em
 * empate, fica quem já estava acima.
 */
import { EARTH_RADIUS_KM, haversineKm } from './geo.js';

const DEFAULT_EXPANSIONS = 20000;
const compiledGraphs = new WeakMap();

export function forgetCompiledGraph(graph) {
  compiledGraphs.delete(graph);
}

export function shortestPath(graph, startId, goalId, options = {}) {
  if (!graph?.nodes?.has(startId) || !graph.nodes.has(goalId)) return null;
  const heuristic = options.heuristic || haversineHeuristic;
  const maxExpansions = options.maxExpansions ?? DEFAULT_EXPANSIONS;
  const start = graph.nodes.get(startId);
  if (startId === goalId) {
    return {
      nodeIds: [startId],
      coordinates: [[start.lng, start.lat]],
      meters: 0,
    };
  }
  return searchCompiled(compileGraph(graph), startId, goalId, heuristic, maxExpansions);
}

function haversineHeuristic(from, to) {
  return haversineKm(from, to) * 1000;
}

function compileGraph(graph) {
  const cached = compiledGraphs.get(graph);
  if (cached) return cached;

  const ids = [];
  const index = new Map();
  const nodes = [];
  for (const [id, node] of graph.nodes) {
    index.set(id, ids.length);
    ids.push(id);
    nodes.push(node);
  }
  const count = ids.length;
  const lat = new Float64Array(count);
  const lng = new Float64Array(count);
  const cosLat = new Float64Array(count);
  for (let cursor = 0; cursor < count; cursor += 1) {
    const node = nodes[cursor];
    lat[cursor] = node.lat;
    lng[cursor] = node.lng;
    cosLat[cursor] = Math.cos((node.lat * Math.PI) / 180);
  }
  const adj = new Array(count);
  for (let from = 0; from < count; from += 1) {
    const list = graph.adj.get(ids[from]) || [];
    const arcs = [];
    for (let cursor = 0; cursor < list.length; cursor += 1) {
      const arc = list[cursor];
      const to = index.get(arc.to);
      if (to === undefined) continue;
      let coordinates = arc.coordinates;
      if (!coordinates || coordinates.length < 2) {
        const fromNode = nodes[from];
        const toNode = nodes[to];
        coordinates = [[fromNode.lng, fromNode.lat], [toNode.lng, toNode.lat]];
      }
      arcs.push({ to, meters: arc.meters, coordinates });
    }
    adj[from] = arcs;
  }

  const compiled = {
    ids,
    index,
    nodes,
    lat,
    lng,
    cosLat,
    adj,
    count,
    gScore: new Float64Array(count),
    gStamp: new Int32Array(count),
    closedStamp: new Int32Array(count),
    cameStamp: new Int32Array(count),
    camePrev: new Int32Array(count),
    cameCoords: new Array(count),
    hScore: new Float64Array(count),
    hStamp: new Int32Array(count),
    generation: 1,
    heapF: [],
    heapId: [],
    heapG: [],
    heapSize: 0,
  };
  compiledGraphs.set(graph, compiled);
  return compiled;
}

function searchCompiled(compiled, startId, goalId, heuristic, maxExpansions) {
  const start = compiled.index.get(startId);
  const goal = compiled.index.get(goalId);
  if (start === undefined || goal === undefined) return null;

  let generation = compiled.generation + 1;
  if (generation >= 0x7fffffff) {
    compiled.gStamp.fill(0);
    compiled.closedStamp.fill(0);
    compiled.cameStamp.fill(0);
    compiled.hStamp.fill(0);
    generation = 1;
  }
  compiled.generation = generation;

  const nodes = compiled.nodes;
  const goalNode = nodes[goal];
  const fast = heuristic === haversineHeuristic;
  const lat = compiled.lat;
  const lng = compiled.lng;
  const cosLat = compiled.cosLat;
  const goalLat = lat[goal];
  const goalLng = lng[goal];
  const goalCos = cosLat[goal];
  // Mesmas operações de haversineKm (bit a bit): o cosseno da latitude já está na tabela.
  const h = fast
    ? (nodeIndex) => {
      if (compiled.hStamp[nodeIndex] === generation) return compiled.hScore[nodeIndex];
      const dLat = ((goalLat - lat[nodeIndex]) * Math.PI) / 180;
      const dLng = ((goalLng - lng[nodeIndex]) * Math.PI) / 180;
      const height = Math.sin(dLat / 2) ** 2
        + cosLat[nodeIndex] * goalCos * Math.sin(dLng / 2) ** 2;
      const value = 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(height))) * 1000;
      compiled.hStamp[nodeIndex] = generation;
      compiled.hScore[nodeIndex] = value;
      return value;
    }
    : (nodeIndex) => heuristic(nodes[nodeIndex], goalNode);

  compiled.gStamp[start] = generation;
  compiled.gScore[start] = 0;
  compiled.heapSize = 0;
  heapPush(compiled, h(start), start, 0);

  let expansions = 0;
  while (compiled.heapSize > 0) {
    const currentId = compiled.heapId[0];
    const currentG = compiled.heapG[0];
    heapPop(compiled);
    if (compiled.gStamp[currentId] !== generation || currentG > compiled.gScore[currentId] + 1e-6) continue;
    if (compiled.closedStamp[currentId] === generation) continue;
    if (currentId === goal) return reconstruct(compiled, start, goal, currentG, generation);
    compiled.closedStamp[currentId] = generation;
    expansions += 1;
    if (expansions > maxExpansions) return null;

    const arcs = compiled.adj[currentId];
    for (let cursor = 0; cursor < arcs.length; cursor += 1) {
      const arc = arcs[cursor];
      const nextG = currentG + arc.meters;
      const seen = compiled.gStamp[arc.to] === generation;
      if (seen && nextG >= compiled.gScore[arc.to] - 1e-6) continue;
      compiled.gStamp[arc.to] = generation;
      compiled.gScore[arc.to] = nextG;
      compiled.cameStamp[arc.to] = generation;
      compiled.camePrev[arc.to] = currentId;
      compiled.cameCoords[arc.to] = arc.coordinates;
      heapPush(compiled, nextG + h(arc.to), arc.to, nextG);
    }
  }
  return null;
}

function heapPush(heap, f, id, g) {
  let index = heap.heapSize;
  heap.heapSize = index + 1;
  const heapF = heap.heapF;
  const heapId = heap.heapId;
  const heapG = heap.heapG;
  heapF[index] = f;
  heapId[index] = id;
  heapG[index] = g;
  while (index > 0) {
    const parent = (index - 1) >> 1;
    if (heapF[parent] <= heapF[index]) break;
    const parentF = heapF[parent];
    const parentId = heapId[parent];
    const parentG = heapG[parent];
    heapF[parent] = heapF[index];
    heapId[parent] = heapId[index];
    heapG[parent] = heapG[index];
    heapF[index] = parentF;
    heapId[index] = parentId;
    heapG[index] = parentG;
    index = parent;
  }
}

function heapPop(heap) {
  const last = heap.heapSize - 1;
  heap.heapSize = last;
  if (last <= 0) return;
  const heapF = heap.heapF;
  const heapId = heap.heapId;
  const heapG = heap.heapG;
  heapF[0] = heapF[last];
  heapId[0] = heapId[last];
  heapG[0] = heapG[last];
  let index = 0;
  while (true) {
    let smallest = index;
    const left = index * 2 + 1;
    const right = left + 1;
    if (left < last && heapF[left] < heapF[smallest]) smallest = left;
    if (right < last && heapF[right] < heapF[smallest]) smallest = right;
    if (smallest === index) break;
    const smallF = heapF[smallest];
    const smallId = heapId[smallest];
    const smallG = heapG[smallest];
    heapF[smallest] = heapF[index];
    heapId[smallest] = heapId[index];
    heapG[smallest] = heapG[index];
    heapF[index] = smallF;
    heapId[index] = smallId;
    heapG[index] = smallG;
    index = smallest;
  }
}

function reconstruct(compiled, start, goal, meters, generation) {
  const nodeIds = [compiled.ids[goal]];
  const segments = [];
  let cursor = goal;
  while (cursor !== start) {
    if (compiled.cameStamp[cursor] !== generation) return null;
    const coordinates = compiled.cameCoords[cursor];
    if (!coordinates) return null;
    segments.push(coordinates);
    const prev = compiled.camePrev[cursor];
    nodeIds.push(compiled.ids[prev]);
    cursor = prev;
  }
  nodeIds.reverse();
  segments.reverse();
  const coordinates = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (!segment?.length) continue;
    if (!coordinates.length) {
      for (let point = 0; point < segment.length; point += 1) coordinates.push(segment[point]);
      continue;
    }
    const last = coordinates[coordinates.length - 1];
    const first = segment[0];
    const startAt = samePoint(last, first) ? 1 : 0;
    for (let point = startAt; point < segment.length; point += 1) coordinates.push(segment[point]);
  }
  return { nodeIds, coordinates, meters };
}

function samePoint(a, b) {
  return Math.abs(a[0] - b[0]) < 1e-12 && Math.abs(a[1] - b[1]) < 1e-12;
}
