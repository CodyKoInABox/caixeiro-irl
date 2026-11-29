import assert from 'node:assert/strict';
import test from 'node:test';
import { ACO } from '../js/aco.js';
import { edgeKey } from '../js/geo.js';

const IDS = ['c1', 'c2', 'c3', 'c4'];

/** Matriz do exemplo original, agora em chave ordenada. O ciclo ótimo custa 80. */
function classicMatrix() {
  const raw = [
    ['c1', 'c2', 10],
    ['c1', 'c3', 15],
    ['c1', 'c4', 20],
    ['c2', 'c3', 35],
    ['c2', 'c4', 25],
    ['c3', 'c4', 30],
  ];
  const distances = {};
  for (const [a, b, cost] of raw) distances[edgeKey(a, b)] = cost;
  return distances;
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

function routeCost(route, distances) {
  let cost = 0;
  for (let i = 0; i < route.length - 1; i += 1) {
    cost += distances[edgeKey(route[i], route[i + 1])];
  }
  return cost;
}

function bruteForceOptimum(ids, distances) {
  const [start, ...rest] = ids;
  let best = Infinity;
  for (const order of permutations(rest)) {
    const route = [start, ...order, start];
    best = Math.min(best, routeCost(route, distances));
  }
  return best;
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return function random() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('força bruta confirma o custo ótimo das 4 cidades', () => {
  const distances = classicMatrix();
  assert.equal(bruteForceOptimum(IDS, distances), 80);
});

test('ACO encontra o custo ótimo da matriz fixa', async () => {
  const distances = classicMatrix();
  const optimum = bruteForceOptimum(IDS, distances);
  const found = [];

  for (let seed = 1; seed <= 6; seed += 1) {
    const aco = new ACO(IDS, distances, {
      alpha: 1,
      beta: 5,
      rho: 0.4,
      Q: 100,
      numAnts: 16,
      maxIterations: 30,
      bestPathReinforcement: true,
      isFullSpeed: true,
      iterationDelay: 0,
      random: mulberry32(seed),
    });
    const result = await aco.start();
    assert.equal(result.cancelled, false);
    assert.ok(result.route);
    assert.equal(result.route[0], result.route.at(-1));
    assert.equal(routeCost(result.route, distances), result.distance);
    found.push(result.distance);
    for (const key of Object.keys(aco.pheromones)) {
      const [left, right] = key.split('|');
      assert.equal(key, edgeKey(left, right));
      assert.equal(key.includes('-'), false);
    }
  }

  assert.equal(Math.min(...found), optimum);
  assert.ok(found.every((cost) => cost === optimum), `custos ${found.join(', ')}`);
});

test('cancelar interrompe a corrida antes do fim', async () => {
  const distances = classicMatrix();
  const aco = new ACO(IDS, distances, {
    numAnts: 4,
    maxIterations: 40,
    iterationDelay: 250,
    isFullSpeed: false,
    random: mulberry32(3),
  });
  const pending = aco.start();
  aco.cancel();
  const result = await pending;
  assert.equal(result.cancelled, true);
  assert.ok(aco.currentIteration < 40);
});
