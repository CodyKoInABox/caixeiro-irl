import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildHaversineMatrix,
  edgeKey,
  haversineKm,
} from '../js/geo.js';

test('haversine Nova York–Filadélfia fica em torno de 129,6 km', () => {
  const novaYork = { lat: 40.7128, lng: -74.006 };
  const filadelfia = { lat: 39.9526, lng: -75.1652 };
  const km = haversineKm(novaYork, filadelfia);
  assert.ok(Math.abs(km - 129.6) < 0.05, `obtido ${km}`);
  assert.equal(km.toFixed(1), '129.6');
  assert.equal(haversineKm(filadelfia, novaYork).toFixed(1), '129.6');
  assert.equal(haversineKm(novaYork, novaYork), 0);
});

test('chave de aresta é ordenada e não depende de hífen no id', () => {
  const a = 'p8k2m1';
  const b = 'q0zz99';
  assert.equal(a.includes('-'), false);
  assert.equal(b.includes('-'), false);
  assert.equal(edgeKey(a, b), edgeKey(b, a));
  assert.equal(edgeKey(a, b), `${a}|${b}`);
  assert.equal(edgeKey(a, b).includes('-'), false);
  assert.equal(edgeKey('c2', 'c10'), edgeKey('c10', 'c2'));
  assert.equal(edgeKey('c10', 'c2'), 'c10|c2');
  assert.throws(() => edgeKey('a-b', 'c'), TypeError);
  assert.throws(() => edgeKey('aa', 'aa'), /diferentes/);
});

test('matriz haversine usa a chave ordenada uma única vez', () => {
  const points = [
    { id: 'ny', lat: 40.7128, lng: -74.006 },
    { id: 'phila', lat: 39.9526, lng: -75.1652 },
  ];
  const matrix = buildHaversineMatrix(points);
  assert.deepEqual(Object.keys(matrix), ['ny|phila']);
  assert.ok(Math.abs(matrix['ny|phila'] - 129.6) < 0.05);
});
