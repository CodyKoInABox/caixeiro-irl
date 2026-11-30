/**
 * A* sobre um grafo direcionado. A heurística padrão é a haversine em metros:
 * admissível porque cada trecho de rua mede pelo menos a linha reta.
 * O heap aceita entradas obsoletas e ignora as que já perderam para um g menor.
 */
import { haversineKm } from './geo.js';

const DEFAULT_EXPANSIONS = 20000;

export function shortestPath(graph, startId, goalId, options = {}) {
  if (!graph?.nodes?.has(startId) || !graph.nodes.has(goalId)) return null;
  const heuristic = options.heuristic || haversineHeuristic;
  const maxExpansions = options.maxExpansions ?? DEFAULT_EXPANSIONS;
  const start = graph.nodes.get(startId);
  const goal = graph.nodes.get(goalId);
  if (startId === goalId) {
    return {
      nodeIds: [startId],
      coordinates: [[start.lng, start.lat]],
      meters: 0,
    };
  }

  const gScore = new Map([[startId, 0]]);
  const came = new Map();
  const closed = new Set();
  const heap = new MinHeap();
  heap.push(heuristic(start, goal), startId, 0);
  let expansions = 0;

  while (heap.size > 0) {
    const current = heap.pop();
    const recorded = gScore.get(current.id);
    if (recorded === undefined || current.g > recorded + 1e-6) continue;
    if (closed.has(current.id)) continue;
    if (current.id === goalId) {
      return reconstruct(came, startId, goalId, current.g);
    }
    closed.add(current.id);
    expansions += 1;
    if (expansions > maxExpansions) return null;

    const arcs = graph.adj.get(current.id) || [];
    for (let index = 0; index < arcs.length; index += 1) {
      const arc = arcs[index];
      const nextNode = graph.nodes.get(arc.to);
      if (!nextNode) continue;
      const nextG = current.g + arc.meters;
      const best = gScore.get(arc.to);
      if (best !== undefined && nextG >= best - 1e-6) continue;
      gScore.set(arc.to, nextG);
      came.set(arc.to, {
        prev: current.id,
        coordinates: arcCoordinates(graph, current.id, arc),
      });
      heap.push(nextG + heuristic(nextNode, goal), arc.to, nextG);
    }
  }

  return null;
}

function haversineHeuristic(from, to) {
  return haversineKm(from, to) * 1000;
}

function arcCoordinates(graph, fromId, arc) {
  if (arc.coordinates?.length >= 2) return arc.coordinates;
  const from = graph.nodes.get(fromId);
  const to = graph.nodes.get(arc.to);
  return [[from.lng, from.lat], [to.lng, to.lat]];
}

function reconstruct(came, startId, goalId, meters) {
  const nodeIds = [goalId];
  const segments = [];
  let cursor = goalId;
  while (cursor !== startId) {
    const step = came.get(cursor);
    if (!step) return null;
    segments.push(step.coordinates);
    nodeIds.push(step.prev);
    cursor = step.prev;
  }
  nodeIds.reverse();
  segments.reverse();
  const coordinates = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (!segment?.length) continue;
    if (!coordinates.length) {
      coordinates.push(...segment);
      continue;
    }
    const last = coordinates[coordinates.length - 1];
    const first = segment[0];
    if (samePoint(last, first)) coordinates.push(...segment.slice(1));
    else coordinates.push(...segment);
  }
  return { nodeIds, coordinates, meters };
}

function samePoint(a, b) {
  return Math.abs(a[0] - b[0]) < 1e-12 && Math.abs(a[1] - b[1]) < 1e-12;
}

class MinHeap {
  constructor() {
    this.items = [];
  }

  get size() {
    return this.items.length;
  }

  push(f, id, g) {
    this.items.push({ f, id, g });
    this.bubble(this.items.length - 1);
  }

  pop() {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (items.length && last) {
      items[0] = last;
      this.sink(0);
    }
    return top;
  }

  bubble(index) {
    const items = this.items;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (items[parent].f <= items[index].f) break;
      [items[parent], items[index]] = [items[index], items[parent]];
      index = parent;
    }
  }

  sink(index) {
    const items = this.items;
    const length = items.length;
    while (true) {
      let smallest = index;
      const left = index * 2 + 1;
      const right = left + 1;
      if (left < length && items[left].f < items[smallest].f) smallest = left;
      if (right < length && items[right].f < items[smallest].f) smallest = right;
      if (smallest === index) break;
      [items[smallest], items[index]] = [items[index], items[smallest]];
      index = smallest;
    }
  }
}
