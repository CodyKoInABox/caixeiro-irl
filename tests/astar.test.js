import assert from 'node:assert/strict';
import test from 'node:test';
import { shortestPath } from '../js/astar.js';
import { haversineKm } from '../js/geo.js';

function meters(a, b) {
  return haversineKm(a, b) * 1000;
}

function graph(nodes, arcs) {
  const nodeMap = new Map(nodes.map(([id, lng, lat]) => [id, { id, lng, lat }]));
  const adj = new Map();
  for (const [from, to, weight] of arcs) {
    const start = nodeMap.get(from);
    const end = nodeMap.get(to);
    const list = adj.get(from) || [];
    list.push({
      to,
      meters: weight,
      coordinates: [[start.lng, start.lat], [end.lng, end.lat]],
    });
    adj.set(from, list);
  }
  return { nodes: nodeMap, adj };
}

const A = { lng: 0, lat: 0 };
const B = { lng: 0.002, lat: 0 };
const C = { lng: 0.001, lat: 0.001 };
const D = { lng: 1, lat: 1 };

test('A* devolve o menor caminho conhecido', () => {
  const direct = meters(A, B) + 500;
  const via = meters(A, C) + meters(C, B);
  const net = graph(
    [['A', A.lng, A.lat], ['B', B.lng, B.lat], ['C', C.lng, C.lat]],
    [
      ['A', 'B', direct],
      ['B', 'A', direct],
      ['A', 'C', meters(A, C)],
      ['C', 'A', meters(C, A)],
      ['C', 'B', meters(C, B)],
      ['B', 'C', meters(B, C)],
    ],
  );
  const path = shortestPath(net, 'A', 'B');
  assert.ok(path);
  assert.deepEqual(path.nodeIds, ['A', 'C', 'B']);
  assert.ok(Math.abs(path.meters - via) < 0.05, `obtido ${path.meters}, esperado ${via}`);
  assert.ok(path.meters < direct);
  assert.equal(path.coordinates[0][0], A.lng);
  assert.equal(path.coordinates.at(-1)[0], B.lng);
});

test('A* em grafo desconexo devolve null', () => {
  const net = graph(
    [['A', A.lng, A.lat], ['B', B.lng, B.lat], ['D', D.lng, D.lat]],
    [
      ['A', 'B', meters(A, B)],
      ['B', 'A', meters(B, A)],
    ],
  );
  assert.equal(shortestPath(net, 'A', 'D'), null);
  assert.equal(shortestPath(net, 'A', 'ausente'), null);
});

test('A* respeita mão única e não usa o atalho no sentido contrário', () => {
  const legal = meters(A, C) + meters(C, B);
  const illegal = meters(B, A);
  const net = graph(
    [['A', A.lng, A.lat], ['B', B.lng, B.lat], ['C', C.lng, C.lat]],
    [
      ['B', 'A', illegal],
      ['A', 'C', meters(A, C)],
      ['C', 'B', meters(C, B)],
    ],
  );
  const path = shortestPath(net, 'A', 'B');
  assert.ok(path);
  assert.deepEqual(path.nodeIds, ['A', 'C', 'B']);
  assert.ok(Math.abs(path.meters - legal) < 0.05);
  assert.ok(path.meters > illegal);
  assert.equal(shortestPath(net, 'A', 'A').meters, 0);
  assert.deepEqual(shortestPath(net, 'A', 'A').nodeIds, ['A']);
});
