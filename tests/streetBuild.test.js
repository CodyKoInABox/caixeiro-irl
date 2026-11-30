import assert from 'node:assert/strict';
import test from 'node:test';
import { createStreetBuild } from '../js/streetBuild.js';
import { graphLines } from '../js/roads.js';

function harness({ reduced = false } = {}) {
  let clock = 0;
  let nextId = 1;
  const frames = new Map();
  const renders = [];
  const build = createStreetBuild({
    render: (network, routes) => renders.push({ network, routes }),
    reducedMotion: () => reduced,
    schedule: (fn) => {
      const id = nextId;
      nextId += 1;
      frames.set(id, fn);
      return id;
    },
    cancelSchedule: (id) => frames.delete(id),
    now: () => clock,
  });
  function frame(ms = 16) {
    clock += ms;
    const ready = [...frames.entries()];
    frames.clear();
    for (const [, fn] of ready) fn();
    return ready.length;
  }
  function parts(collection) {
    return collection.features[0]?.geometry.coordinates.length ?? 0;
  }
  return { build, frame, renders, parts, frames };
}

const line = (n) => Array.from({ length: n }, (_, index) => [index * 0.001, index * 0.001]);

test('a rede chega em lotes e cada quadro entrega um único setData', () => {
  const { build, frame, renders, parts } = harness();
  build.addNetwork(Array.from({ length: 200 }, () => line(3)));
  build.addRoute(line(10));
  let frames = 0;
  while (!build.idle() && frames < 200) {
    frame();
    frames += 1;
  }
  assert.ok(build.idle());
  assert.ok(frames > 1 && frames <= 60, `quadros ${frames}`);
  assert.equal(renders.length, frames);
  const last = renders.at(-1);
  assert.equal(parts(last.network), 200);
  assert.equal(parts(last.routes), 1);
});

test('a rota aparece parcial antes de terminar o traço', () => {
  const { build, frame, renders, parts } = harness();
  const route = line(30);
  build.addRoute(route);
  frame(0);
  const early = renders.at(-1);
  assert.equal(early.routes.features[0].geometry.coordinates.length, 1);
  const partialLength = parts(early.routes);
  assert.ok(partialLength >= 1);
  while (!build.idle()) frame(20);
  const final = renders.at(-1);
  const [finished] = final.routes.features[0].geometry.coordinates;
  assert.equal(finished.length, route.length);
  assert.deepEqual(finished[0], route[0]);
});

test('movimento reduzido desenha tudo de uma vez, sem traço', () => {
  const { build, frame, renders, parts } = harness({ reduced: true });
  build.addNetwork(Array.from({ length: 40 }, () => line(2)));
  build.addRoute(line(12));
  build.addRoute(line(12));
  frame(0);
  assert.ok(build.idle());
  const only = renders.at(-1);
  assert.equal(parts(only.network), 40);
  assert.equal(parts(only.routes), 2);
});

test('o acúmulo de rotas para em 1500 traços', () => {
  const { build, frame, renders, parts } = harness({ reduced: true });
  for (let index = 0; index < 1600; index += 1) build.addRoute(line(2));
  frame(0);
  assert.equal(parts(renders.at(-1).routes), 1500);
});

test('limpar cancela o quadro pendente e esvazia o mapa', () => {
  const { build, frame, renders, frames } = harness();
  build.addNetwork([line(4)]);
  build.addRoute(line(6));
  build.clear();
  assert.equal(frames.size, 0);
  const cleared = renders.at(-1);
  assert.equal(cleared.network.features.length, 0);
  assert.equal(cleared.routes.features.length, 0);
  frame();
  assert.ok(build.idle());
});

test('settle resolve quando a fila esvazia e aceita entradas vazias', async () => {
  const { build, frame } = harness({ reduced: true });
  build.addRoute(null);
  build.addNetwork([]);
  assert.ok(build.idle());
  await build.settle(10);
  build.addRoute(line(3));
  const done = build.settle(5000);
  frame(0);
  await done;
  assert.ok(build.idle());
});

test('graphLines devolve cada trecho uma vez, nos dois sentidos', () => {
  const graph = {
    adj: new Map([
      ['a', [{ to: 'b', meters: 5, coordinates: [[0, 0], [1, 0]] }]],
      ['b', [{ to: 'a', meters: 5, coordinates: [[1, 0], [0, 0]] }, { to: 'c', meters: 3, coordinates: [[1, 0], [2, 0]] }]],
      ['c', []],
    ]),
  };
  const lines = graphLines(graph);
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0], [[0, 0], [1, 0]]);
});
