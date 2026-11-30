import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { chordDeviationMeters } from '../js/polyline.js';
import { createRouter } from '../js/routing.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/midtown-roads.json', import.meta.url), 'utf8'));
const midtown = [
  { id: 'sw', lng: -73.9878881, lat: 40.7547554, name: 'Sudoeste' },
  { id: 'se', lng: -73.9827118, lat: 40.7567712, name: 'Sudeste' },
  { id: 'mid', lng: -73.9855335, lat: 40.7579634, name: 'Centro' },
  { id: 'n', lng: -73.9840983, lat: 40.7614503, name: 'Norte' },
];

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

test('a malha OSM alimenta a matriz e a geometria, e a segunda chamada usa o cache', async () => {
  let hits = 0;
  const router = createRouter({
    endpoints: ['https://overpass.test/interpreter'],
    minGapMs: 0,
    yieldEvery: 0,
    fetchImpl: async (url) => {
      hits += 1;
      assert.match(String(url), /overpass\.test/);
      return jsonResponse(fixture);
    },
  });
  const first = await router.network(midtown);
  const second = await router.network(midtown);
  assert.equal(first.source, 'osm');
  assert.equal(first.partial, false);
  assert.equal(hits, 1);
  assert.equal(second.source, 'osm');
  const line = Object.values(first.geometries).find((item) => item.street && chordDeviationMeters(item.coordinates) > 20);
  assert.ok(line, 'alguma ligação precisa dobrar a rua');
  assert.equal(Object.keys(first.distances).length, 6);
});

test('sem malha, a métrica cai para o OSRM com a mesma interface', async () => {
  const router = createRouter({
    endpoints: ['https://overpass.test/interpreter'],
    osrmBase: 'https://osrm.test',
    minGapMs: 0,
    fetchImpl: async (url) => {
      const href = String(url);
      if (href.includes('overpass.test')) return jsonResponse({ remark: 'timeout' }, 200);
      if (href.includes('/table/')) {
        return jsonResponse({
          code: 'Ok',
          distances: [
            [0, 1200, 900, 1500],
            [1100, 0, 700, 800],
            [900, 700, 0, 600],
            [1600, 800, 600, 0],
          ],
        });
      }
      const coords = href.split('/driving/')[1].split('?')[0].split(';');
      const parse = (text) => text.split(',').map(Number);
      const [lng1, lat1] = parse(coords[0]);
      const [lng2, lat2] = parse(coords[1]);
      return jsonResponse({
        code: 'Ok',
        routes: [{
          distance: 1000,
          geometry: {
            type: 'LineString',
            coordinates: [[lng1, lat1], [(lng1 + lng2) / 2 + 0.0012, (lat1 + lat2) / 2], [lng2, lat2]],
          },
        }],
      });
    },
  });
  const report = await router.network(midtown);
  assert.equal(report.source, 'osrm');
  assert.equal(report.reason, 'overpass');
  const bent = Object.values(report.geometries).filter((item) => item.street && chordDeviationMeters(item.coordinates) > 20);
  assert.equal(bent.length, 6);
  assert.equal(Object.keys(report.distances).length, 6);
});

test('sem malha e sem OSRM não há distância nem linha reta', async () => {
  const router = createRouter({
    endpoints: ['https://overpass.test/interpreter'],
    osrmBase: 'https://osrm.test',
    minGapMs: 0,
    fetchImpl: async () => {
      throw new Error('offline');
    },
  });
  const report = await router.network(midtown.slice(0, 2));
  assert.equal(report.source, 'unavailable');
  assert.equal(report.reason, 'both');
  assert.equal(report.distances, null);
  assert.deepEqual(report.geometries, {});
});

test('ponto longe da malha sem OSRM deixa a matriz indisponível, sem reta', async () => {
  const river = { id: 'rio', lng: -74.015, lat: 40.76, name: 'Rio' };
  const router = createRouter({
    endpoints: ['https://overpass.test/interpreter'],
    osrmBase: 'https://osrm.test',
    minGapMs: 0,
    fetchImpl: async (url) => {
      if (String(url).includes('overpass.test')) return jsonResponse(fixture);
      throw new Error('osrm offline');
    },
  });
  const report = await router.network([midtown[0], midtown[2], river]);
  assert.equal(report.source, 'unavailable');
  assert.equal(report.reason, 'gaps');
  assert.equal(report.distances, null);
  assert.deepEqual(report.geometries, {});
});

test('área grande demais não consulta a malha e segue para o OSRM', async () => {
  const calls = [];
  const router = createRouter({
    endpoints: ['https://overpass.test/interpreter'],
    osrmBase: 'https://osrm.test',
    minGapMs: 0,
    fetchImpl: async (url) => {
      calls.push(String(url));
      if (String(url).includes('overpass')) throw new Error('não deveria consultar a malha');
      return jsonResponse({
        code: 'Ok',
        distances: [[0, 130000], [130000, 0]],
      });
    },
  });
  const report = await router.network([
    { id: 'ny', lng: -74.006, lat: 40.7128 },
    { id: 'phl', lng: -75.1652, lat: 39.9526 },
  ]);
  assert.equal(report.source, 'osrm');
  assert.equal(report.reason, 'area');
  assert.ok(calls.every((url) => url.includes('osrm.test')));
  assert.ok(Math.abs(report.distances['ny|phl'] - 130) < 0.001);
});

test('cancelar no meio da consulta abandona a métrica', async () => {
  const router = createRouter({
    endpoints: ['https://overpass.test/interpreter'],
    minGapMs: 0,
    fetchImpl: () => new Promise(() => {}),
  });
  const report = await router.network(midtown.slice(0, 2), { shouldAbort: () => true });
  assert.equal(report.aborted, true);
});
