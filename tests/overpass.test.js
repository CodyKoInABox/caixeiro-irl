import assert from 'node:assert/strict';
import test from 'node:test';
import { OverpassError, parseOverpassResponse } from '../js/overpass.js';

const cafe = { id: 'cafe', unnamed: 'Café sem nome' };

test('Overpass com elementos vira pontos, inclusive way e sem nome', () => {
  const { pois } = parseOverpassResponse({
    elements: [
      {
        type: 'node',
        id: 101,
        lat: 40.7581,
        lon: -73.9856,
        tags: { amenity: 'cafe', name: 'Café da Broadway' },
      },
      {
        type: 'node',
        id: 104,
        lat: 40.7575,
        lon: -73.9835,
        tags: { amenity: 'cafe' },
      },
      {
        type: 'way',
        id: 205,
        center: { lat: 40.7601, lon: -73.9871 },
        tags: { amenity: 'cafe', name: 'Cafeteria do Parque' },
      },
    ],
  }, cafe);

  assert.deepEqual(pois.map((poi) => poi.name), [
    'Café da Broadway',
    'Café sem nome',
    'Cafeteria do Parque',
  ]);
  assert.equal(pois[0].id, 'poin101');
  assert.equal(pois[2].id, 'poiw205');
  assert.equal(pois[2].lng, -73.9871);
  assert.equal(pois[2].lat, 40.7601);
});

test('lista vazia sem remark é um resultado legítimo', () => {
  const parsed = parseOverpassResponse({ elements: [] }, cafe);
  assert.deepEqual(parsed, { pois: [] });
});

test('remark de timeout sem elemento útil é erro e não parece lista vazia', () => {
  assert.throws(
    () => parseOverpassResponse({
      remark: 'runtime error: Query timed out in "query" at line 1.',
      elements: [],
    }, cafe),
    (error) => {
      assert.ok(error instanceof OverpassError);
      assert.equal(error.code, 'remark');
      assert.match(error.message, /timed out/);
      return true;
    },
  );
});

test('JSON sem elements é erro', () => {
  assert.throws(
    () => parseOverpassResponse({ version: 0.6, generator: 'Overpass API' }, cafe),
    (error) => {
      assert.ok(error instanceof OverpassError);
      assert.equal(error.code, 'network');
      return true;
    },
  );
});
