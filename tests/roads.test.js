import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ACO } from '../js/aco.js';
import { shortestPath } from '../js/astar.js';
import { edgeKey, haversineKm } from '../js/geo.js';
import { chordDeviationMeters } from '../js/polyline.js';
import {
  MAX_SIDE_M,
  buildRoadGraph,
  buildRoadMatrix,
  coverageBbox,
  packGraph,
  unpackGraph,
  wayDirection,
} from '../js/roads.js';

const bend = {
  elements: [
    {
      type: 'way',
      id: 1,
      tags: { highway: 'residential', name: 'Rua do Meio' },
      nodes: [1, 3, 2],
      geometry: [
        { lat: 0, lon: 0 },
        { lat: 0.001, lon: 0.001 },
        { lat: 0, lon: 0.002 },
      ],
    },
    {
      type: 'way',
      id: 2,
      tags: { highway: 'residential', oneway: 'yes', name: 'Volta' },
      nodes: [2, 1],
      geometry: [
        { lat: 0, lon: 0.002 },
        { lat: 0, lon: 0 },
      ],
    },
    {
      type: 'way',
      id: 3,
      tags: { highway: 'unclassified', oneway: '-1' },
      nodes: [1, 4],
      geometry: [
        { lat: 0, lon: 0 },
        { lat: -0.001, lon: 0 },
      ],
    },
    {
      type: 'way',
      id: 4,
      tags: { highway: 'footway', name: 'Calçada' },
      nodes: [1, 5],
      geometry: [
        { lat: 0, lon: 0 },
        { lat: 0.01, lon: 0 },
      ],
    },
    {
      type: 'way',
      id: 5,
      tags: { highway: 'service', access: 'private' },
      nodes: [1, 6],
      geometry: [
        { lat: 0, lon: 0 },
        { lat: 0, lon: 0.0004 },
      ],
    },
  ],
};

function hasArc(graph, from, to) {
  return (graph.adj.get(from) || []).some((arc) => arc.to === to);
}

test('sentido de mão única segue a etiqueta, a rotatória e a motorway', () => {
  assert.equal(wayDirection({ highway: 'residential' }), 'both');
  assert.equal(wayDirection({ highway: 'residential', oneway: 'yes' }), 'forward');
  assert.equal(wayDirection({ highway: 'residential', oneway: '-1' }), 'backward');
  assert.equal(wayDirection({ highway: 'residential', junction: 'roundabout' }), 'forward');
  assert.equal(wayDirection({ highway: 'motorway' }), 'forward');
  assert.equal(wayDirection({ highway: 'motorway', oneway: 'no' }), 'both');
});

test('fixture OSM vira grafo, ignora calçada e respeita mão única', () => {
  const graph = buildRoadGraph(bend.elements, { contract: false });
  assert.ok(graph);
  assert.equal(graph.nodes.has('5'), false);
  assert.equal(graph.nodes.has('6'), false);
  assert.equal(hasArc(graph, '1', '2'), false);
  assert.equal(hasArc(graph, '2', '1'), true);
  assert.equal(hasArc(graph, '1', '4'), false);
  assert.equal(hasArc(graph, '4', '1'), true);
  assert.equal(hasArc(graph, '1', '3'), true);
  assert.equal(hasArc(graph, '3', '2'), true);
  const through = (graph.adj.get('1') || []).find((arc) => arc.to === '3');
  assert.deepEqual(through.coordinates, [[0, 0], [0.001, 0.001]]);
});

test('matriz viária usa o caminho legal com a curva e marca ponto longe da malha', async () => {
  const graph = buildRoadGraph(bend.elements, { contract: false });
  const points = [
    { id: 'a', lng: 0, lat: 0 },
    { id: 'b', lng: 0.002, lat: 0 },
    { id: 'z', lng: 0.2, lat: 0.2 },
  ];
  const matrix = await buildRoadMatrix(points, graph, { yieldEvery: 0 });
  const key = edgeKey('a', 'b');
  const geometry = matrix.geometries[key];
  assert.equal(geometry.street, true);
  assert.ok(geometry.coordinates.some((pair) => Math.abs(pair[1] - 0.001) < 1e-6));
  assert.ok(chordDeviationMeters(geometry.coordinates) > 40);
  const straight = haversineKm(points[0], points[1]);
  assert.ok(matrix.distances[key] > straight);
  const farKey = edgeKey('a', 'z');
  assert.equal(matrix.distances[farKey], undefined);
  assert.equal(matrix.geometries[farKey], undefined);
  assert.equal(matrix.partial, true);
  assert.ok(matrix.farIds.includes('z'));
  assert.equal(matrix.usable, true);
});

test('área maior que o limite da malha é recusada antes da consulta', () => {
  const bbox = coverageBbox([
    { lng: -74.006, lat: 40.7128 },
    { lng: -75.1652, lat: 39.9526 },
  ]);
  assert.equal(bbox.tooBig, true);
  assert.ok(bbox.sideM > MAX_SIDE_M);
  const local = coverageBbox([
    { lng: -73.9855, lat: 40.758 },
    { lng: -73.984, lat: 40.759 },
  ]);
  assert.equal(local.tooBig, false);
});

test('contração preserva o menor caminho e o empacotamento sobrevive à ida e volta', () => {
  const open = buildRoadGraph(bend.elements, { contract: false });
  const closed = buildRoadGraph(bend.elements, { contract: true });
  const before = shortestPath(open, '1', '2');
  const after = shortestPath(closed, '1', '2');
  assert.ok(before && after);
  assert.ok(Math.abs(before.meters - after.meters) < 0.2, `${before.meters} vs ${after.meters}`);
  const restored = unpackGraph(packGraph(closed));
  const packed = shortestPath(restored, '1', '2');
  assert.ok(Math.abs(packed.meters - after.meters) < 0.2);
});

test('ACO encontra o ótimo de uma matriz viária fixa', async () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/midtown-roads.json', import.meta.url), 'utf8'));
  const graph = buildRoadGraph(fixture.elements);
  assert.ok(graph);
  assert.ok(graph.nodes.size > 20);
  const points = [
    { id: 'sw', lng: -73.9878881, lat: 40.7547554 },
    { id: 'se', lng: -73.9827118, lat: 40.7567712 },
    { id: 'mid', lng: -73.9855335, lat: 40.7579634 },
    { id: 'n', lng: -73.9840983, lat: 40.7614503 },
  ];
  const matrix = await buildRoadMatrix(points, graph, { yieldEvery: 0 });
  assert.equal(matrix.usable, true);
  assert.equal(matrix.partial, false);
  for (const point of points) {
    assert.equal(matrix.farIds.includes(point.id), false);
  }
  const open = buildRoadGraph(fixture.elements, { contract: false });
  const viaOpen = shortestPath(open, '42428308', '42439968');
  const viaClosed = shortestPath(graph, '42428308', '42439968');
  assert.ok(viaOpen && viaClosed);
  assert.ok(Math.abs(viaOpen.meters - viaClosed.meters) < 1, `${viaOpen.meters} vs ${viaClosed.meters}`);
  assert.ok(chordDeviationMeters(matrix.geometries[edgeKey('sw', 'n')].coordinates) > 20);

  const ids = points.map((point) => point.id);
  const optimum = bruteForceOptimum(ids, matrix.distances);
  const found = [];
  for (let seed = 1; seed <= 4; seed += 1) {
    const aco = new ACO(ids, matrix.distances, {
      alpha: 1,
      beta: 5,
      rho: 0.4,
      Q: 100,
      numAnts: 12,
      maxIterations: 25,
      bestPathReinforcement: true,
      isFullSpeed: true,
      iterationDelay: 0,
      random: mulberry32(seed),
    });
    const result = await aco.start();
    assert.equal(result.route[0], result.route.at(-1));
    assert.ok(Math.abs(result.distance - routeCost(result.route, matrix.distances)) < 1e-6);
    found.push(result.distance);
  }
  assert.ok(Math.abs(Math.min(...found) - optimum) < 1e-6, `ótimo ${optimum}, achados ${found.join(', ')}`);
});

function routeCost(route, distances) {
  let cost = 0;
  for (let index = 0; index < route.length - 1; index += 1) {
    cost += distances[edgeKey(route[index], route[index + 1])];
  }
  return cost;
}

function bruteForceOptimum(ids, distances) {
  const [start, ...rest] = ids;
  let best = Infinity;
  for (const order of permutations(rest)) {
    best = Math.min(best, routeCost([start, ...order, start], distances));
  }
  return best;
}

function permutations(items) {
  if (items.length <= 1) return [items];
  const all = [];
  items.forEach((item, index) => {
    const rest = items.slice(0, index).concat(items.slice(index + 1));
    for (const perm of permutations(rest)) all.push([item, ...perm]);
  });
  return all;
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return function random() {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
