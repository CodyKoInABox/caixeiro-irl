import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chordDeviationMeters,
  distanceToPathMeters,
  measurePath,
  pointAlong,
} from '../js/polyline.js';

test('o meio do caminho de uma curva em L fica no vértice, não na diagonal', () => {
  const coordinates = [[0, 0], [0, 0.001], [0.001, 0.001]];
  const path = measurePath(coordinates);
  assert.equal(path.cumulative.length, 3);
  assert.ok(path.km > 0.2);
  const mid = pointAlong(path, 0.5);
  const corner = distanceToPathMeters(mid[0], mid[1], [[0, 0.001]]);
  const diagonal = [0.0005, 0.0005];
  const toDiagonal = distanceToPathMeters(diagonal[0], diagonal[1], [mid]);
  assert.ok(corner < 1, `afastamento do vértice ${corner}`);
  assert.ok(toDiagonal > 40, `o meio não pode cair na diagonal, afastou ${toDiagonal}`);
  assert.deepEqual(pointAlong(path, 0), [0, 0]);
  assert.deepEqual(pointAlong(path, 1).map((value) => Number(value.toFixed(6))), [0.001, 0.001]);
  assert.ok(chordDeviationMeters(coordinates) > 40);
  assert.equal(chordDeviationMeters([[0, 0], [1, 1]]), 0);
});

test('um ponto sobre o segmento tem distância quase zero', () => {
  const distance = distanceToPathMeters(0, 0.0004, [[0, 0], [0, 0.001], [0.001, 0.001]]);
  assert.ok(distance < 1, String(distance));
});
