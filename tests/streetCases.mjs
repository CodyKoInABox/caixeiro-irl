/**
 * Casos determinísticos da geometria das ruas.
 * O fixture de Midtown é OSM real; a grelha sintética tem o tamanho que a
 * página aceita (milhares de vias, nós de forma a cada ~20 m, mãos únicas).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { shortestPath } from '../js/astar.js';
import { buildRoadGraph, buildRoadMatrix } from '../js/roads.js';

export const CITY = {
  cols: 12,
  rows: 12,
  shapeEvery: 3,
  blockM: 80,
  baseLng: -73.99,
  baseLat: 40.75,
  points: 16,
  far: true,
};

/** Malha no teto prático da página: ~3,2 km, milhares de vias, 100 pontos. */
export const PERF = {
  cols: 40,
  rows: 40,
  shapeEvery: 3,
  blockM: 80,
  baseLng: -73.99,
  baseLat: 40.75,
  points: 100,
  far: false,
  chain: 4000,
  astarSamples: 2000,
};

const midtown = JSON.parse(readFileSync(new URL('./fixtures/midtown-roads.json', import.meta.url), 'utf8'));

const bendElements = [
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
];

export function cityElements(spec) {
  const {
    cols,
    rows,
    shapeEvery,
    blockM,
    baseLng,
    baseLat,
  } = spec;
  const latPerM = 1 / 110540;
  const lngPerM = 1 / (111320 * Math.cos((baseLat * Math.PI) / 180));
  const elements = [];
  let nextId = 1;
  const freshId = () => String(nextId++);
  const inter = [];
  for (let r = 0; r <= rows; r += 1) {
    const line = [];
    for (let c = 0; c <= cols; c += 1) line.push(freshId());
    inter.push(line);
  }

  const point = (c, r) => ({
    lat: baseLat + r * blockM * latPerM,
    lon: baseLng + c * blockM * lngPerM,
  });

  function addSegment(from, to, oneway, highway) {
    const nodes = [from.node];
    const geometry = [{ lat: from.lat, lon: from.lon }];
    for (let step = 1; step <= shapeEvery; step += 1) {
      const t = step / (shapeEvery + 1);
      const wobble = (step % 2 === 0 ? 1 : -1) * 0.000004;
      nodes.push(freshId());
      geometry.push({
        lat: from.lat + (to.lat - from.lat) * t + wobble,
        lon: from.lon + (to.lon - from.lon) * t + wobble,
      });
    }
    nodes.push(to.node);
    geometry.push({ lat: to.lat, lon: to.lon });
    elements.push({
      type: 'way',
      id: elements.length + 1,
      tags: { highway, ...(oneway ? { oneway: 'yes' } : {}) },
      nodes,
      geometry,
    });
  }

  for (let r = 0; r <= rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      addSegment(
        { ...point(c, r), node: inter[r][c] },
        { ...point(c + 1, r), node: inter[r][c + 1] },
        r % 3 === 0,
        r % 5 === 0 ? 'secondary' : 'residential',
      );
    }
  }
  for (let c = 0; c <= cols; c += 1) {
    for (let r = 0; r < rows; r += 1) {
      addSegment(
        { ...point(c, r), node: inter[r][c] },
        { ...point(c, r + 1), node: inter[r + 1][c] },
        c % 4 === 0,
        c % 6 === 0 ? 'tertiary' : 'residential',
      );
    }
  }

  if (cols >= 4 && rows >= 3) {
    addSegment(
      { ...point(1, 1), node: inter[1][1] },
      { ...point(4, 2), node: inter[2][4] },
      false,
      'primary',
    );
    const hiddenA = point(0, 2);
    const hiddenB = point(2, 0);
    elements.push({
      type: 'way',
      id: elements.length + 1,
      tags: { highway: 'residential', access: 'private' },
      nodes: [freshId(), freshId()],
      geometry: [
        { lat: hiddenA.lat, lon: hiddenA.lon },
        { lat: hiddenB.lat, lon: hiddenB.lon },
      ],
    });
    const corner = point(0, 0);
    elements.push({
      type: 'way',
      id: elements.length + 1,
      tags: { highway: 'footway', name: 'Calçada' },
      nodes: [inter[0][0], freshId()],
      geometry: [
        { lat: corner.lat, lon: corner.lon },
        { lat: corner.lat + 0.0004, lon: corner.lon + 0.0002 },
      ],
    });
  }

  return { elements, inter };
}

export function cityPoints(spec) {
  const { cols, rows, blockM, baseLng, baseLat, points, far } = spec;
  const latPerM = 1 / 110540;
  const lngPerM = 1 / (111320 * Math.cos((baseLat * Math.PI) / 180));
  const height = rows + 1;
  const width = cols + 1;
  const total = height * width;
  if (points > total) throw new Error(`a grelha só tem ${total} cruzamentos para ${points} pontos`);
  // Passo coprimo com a grelha: espalha os pontos em vez de agrupá-los na primeira linha.
  const stride = 97;
  const chosen = [];
  const used = new Set();
  for (let step = 0; chosen.length < points && step < total; step += 1) {
    const linear = (13 + step * stride) % total;
    const r = Math.floor(linear / width);
    const c = linear % width;
    const key = `${r}:${c}`;
    if (used.has(key)) continue;
    used.add(key);
    chosen.push({
      id: `p${chosen.length.toString(36)}`,
      lng: baseLng + c * blockM * lngPerM + 0.000021,
      lat: baseLat + r * blockM * latPerM - 0.000017,
    });
  }
  if (chosen.length !== points) {
    throw new Error(`amostra incompleta: ${chosen.length} de ${points}`);
  }
  if (far) {
    chosen.push({ id: 'longe', lng: baseLng + 1.4, lat: baseLat + 1.1 });
  }
  return chosen;
}

export function chainElements(count, oneway) {
  const nodes = [];
  const geometry = [];
  for (let index = 0; index < count + 2; index += 1) {
    nodes.push(String(index + 1));
    geometry.push({
      lat: 40.75 + index * 0.00008,
      lon: -73.99 + index * 0.00005 + Math.sin(index * 0.35) * 0.000012,
    });
  }
  return [{
    type: 'way',
    id: 1,
    tags: { highway: 'residential', ...(oneway ? { oneway: 'yes' } : {}) },
    nodes,
    geometry,
  }];
}

export function chainPoints(count) {
  const last = count + 1;
  return [
    { id: 'inicio', lng: -73.99 + 0.000004, lat: 40.75 + 0.000003 },
    {
      id: 'fim',
      lng: -73.99 + last * 0.00005 + Math.sin(last * 0.35) * 0.000012 - 0.000004,
      lat: 40.75 + last * 0.00008 + 0.000003,
    },
  ];
}

function samplePaths(graph, count) {
  if (!graph) return null;
  const ids = [...graph.nodes.keys()];
  const paths = [];
  const steps = Math.min(count, ids.length);
  for (let index = 0; index < steps; index += 1) {
    const from = ids[Math.floor((index * ids.length) / steps)];
    const to = ids[(Math.floor(((index * 3 + 1) * ids.length) / steps) + 1) % ids.length];
    const path = shortestPath(graph, from, to);
    paths.push(path
      ? {
        from,
        to,
        meters: path.meters,
        nodeIds: path.nodeIds,
        coordinates: path.coordinates,
      }
      : { from, to, path: null });
  }
  return paths;
}

function serializeGraph(graph) {
  if (!graph) return null;
  const nodes = [];
  for (const node of graph.nodes.values()) nodes.push([node.id, node.lng, node.lat]);
  const adj = [];
  for (const [from, list] of graph.adj) {
    adj.push([
      from,
      list.map((arc) => [arc.to, arc.meters, arc.coordinates]),
    ]);
  }
  return { nodes, adj };
}

function serializeMatrix(matrix) {
  return {
    aborted: matrix.aborted,
    partial: matrix.partial,
    usable: matrix.usable,
    streetPairs: matrix.streetPairs,
    farIds: matrix.farIds,
    distances: matrix.distances,
    geometries: matrix.geometries,
  };
}

export async function captureElements(elements, points, pathSamples = 8) {
  const open = buildRoadGraph(elements, { contract: false });
  const closed = buildRoadGraph(elements, { contract: true });
  const matrix = closed
    ? await buildRoadMatrix(points, closed, { yieldEvery: 0 })
    : null;
  return {
    openNodes: open?.nodes.size ?? null,
    openArcs: open ? arcCount(open) : null,
    closedNodes: closed?.nodes.size ?? null,
    closedArcs: closed ? arcCount(closed) : null,
    openPaths: samplePaths(open, pathSamples),
    closedGraph: serializeGraph(closed),
    closedPaths: samplePaths(closed, pathSamples),
    matrix: matrix ? serializeMatrix(matrix) : null,
  };
}

function arcCount(graph) {
  let count = 0;
  for (const list of graph.adj.values()) count += list.length;
  return count;
}

export async function captureCorrectness() {
  const city = cityElements(CITY);
  const chainCount = 120;
  return {
    bend: await captureElements(bendElements, [
      { id: 'a', lng: 0, lat: 0 },
      { id: 'b', lng: 0.002, lat: 0 },
      { id: 'z', lng: 0.2, lat: 0.2 },
    ], 6),
    midtown: await captureElements(midtown.elements, [
      { id: 'sw', lng: -73.9878881, lat: 40.7547554 },
      { id: 'se', lng: -73.9827118, lat: 40.7567712 },
      { id: 'mid', lng: -73.9855335, lat: 40.7579634 },
      { id: 'n', lng: -73.9840983, lat: 40.7614503 },
    ], 8),
    city: await captureElements(city.elements, cityPoints(CITY), 8),
    chain: await captureElements(chainElements(chainCount, false), chainPoints(chainCount), 4),
    chainOneway: await captureElements(chainElements(chainCount, true), chainPoints(chainCount), 4),
  };
}

export async function capturePerfDigest() {
  const built = cityElements(PERF);
  const closed = buildRoadGraph(built.elements, { contract: true });
  if (!closed) throw new Error('a malha de desempenho foi recusada pelos limites');
  const points = cityPoints(PERF);
  const matrix = await buildRoadMatrix(points, closed, { yieldEvery: 0 });
  const expectedPairs = (points.length * (points.length - 1)) / 2;
  if (!PERF.far && matrix.streetPairs !== expectedPairs) {
    throw new Error(`malha de desempenho não liga todos os pares: ${matrix.streetPairs} de ${expectedPairs}`);
  }
  const payload = {
    closedNodes: closed.nodes.size,
    closedArcs: arcCount(closed),
    closedGraph: serializeGraph(closed),
    closedPaths: samplePaths(closed, 6),
    matrix: serializeMatrix(matrix),
    chain: await captureElements(chainElements(PERF.chain, false), chainPoints(PERF.chain), 2),
  };
  return {
    sha256: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
    closedNodes: payload.closedNodes,
    closedArcs: payload.closedArcs,
    streetPairs: matrix.streetPairs,
    partial: matrix.partial,
  };
}

export function firstDiff(a, b, path = '$') {
  if (Object.is(a, b)) return null;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    const left = JSON.stringify(a);
    const right = JSON.stringify(b);
    return `${path}: ${truncate(left)} !== ${truncate(right)}`;
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    return `${path}: array vs objeto`;
  }
  if (Array.isArray(a)) {
    if (a.length !== b.length) return `${path}: comprimento ${a.length} !== ${b.length}`;
    for (let index = 0; index < a.length; index += 1) {
      const diff = firstDiff(a[index], b[index], `${path}[${index}]`);
      if (diff) return diff;
    }
    return null;
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length || aKeys.some((key, index) => key !== bKeys[index])) {
    return `${path}: chaves ${truncate(aKeys.join(','))} !== ${truncate(bKeys.join(','))}`;
  }
  for (const key of aKeys) {
    const diff = firstDiff(a[key], b[key], `${path}.${key}`);
    if (diff) return diff;
  }
  return null;
}

function truncate(text) {
  if (text.length <= 240) return text;
  return `${text.slice(0, 240)}…`;
}
