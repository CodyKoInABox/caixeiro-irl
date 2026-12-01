/**
 * Benchmark da geometria das ruas (contração da malha + matriz A*).
 *
 *   node scripts/bench-street-geometry.mjs --save    # grava a referência
 *   node scripts/bench-street-geometry.mjs --check   # compara com a referência
 *   node scripts/bench-street-geometry.mjs --time    # só mede o tempo
 *
 * A referência de correção é exata (mesmo grafo, mesmos metros, mesmas
 * polilinhas). O caso grande entra como SHA-256 para não versionar dezenas
 * de megabytes. yieldEvery fica em 0: o número abaixo é CPU, sem setTimeout.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { shortestPath } from '../js/astar.js';
import { buildRoadGraph, buildRoadMatrix } from '../js/roads.js';
import {
  PERF,
  captureCorrectness,
  capturePerfDigest,
  chainElements,
  cityElements,
  cityPoints,
  firstDiff,
} from '../tests/streetCases.mjs';

const REFERENCE = new URL('../tests/fixtures/street-geometry-reference.json', import.meta.url);
const BASELINE = new URL('../benchmarks/street-geometry-baseline.json', import.meta.url);

const mode = process.argv.includes('--save')
  ? 'save'
  : process.argv.includes('--check')
    ? 'check'
    : process.argv.includes('--time')
      ? 'time'
      : 'check';

if (mode === 'save' || mode === 'check') {
  const cases = await captureCorrectness();
  const perf = await capturePerfDigest();
  if (mode === 'save') {
    const body = {
      version: 1,
      note: 'Saída exata do algoritmo antes das otimizações de desempenho. Comparar com igualdade, não com tolerância.',
      perf: {
        params: PERF,
        sha256: perf.sha256,
        closedNodes: perf.closedNodes,
        closedArcs: perf.closedArcs,
        streetPairs: perf.streetPairs,
        partial: perf.partial,
      },
      cases,
    };
    writeFileSync(REFERENCE, JSON.stringify(body));
    console.log(`referência gravada (${perf.sha256.slice(0, 12)}…, ${perf.closedNodes} nós, ${perf.streetPairs} pares)`);
  } else {
    const expected = JSON.parse(readFileSync(REFERENCE, 'utf8'));
    const diff = firstDiff(cases, expected.cases);
    if (diff) {
      console.error(`diferença na referência: ${diff}`);
      process.exitCode = 1;
    } else if (perf.sha256 !== expected.perf.sha256) {
      console.error(`hash do caso grande mudou\n  esperado ${expected.perf.sha256}\n  obtido   ${perf.sha256}`);
      process.exitCode = 1;
    } else if (perf.closedNodes !== expected.perf.closedNodes || perf.streetPairs !== expected.perf.streetPairs) {
      console.error(`tamanho do caso grande mudou: nós ${perf.closedNodes}, pares ${perf.streetPairs}`);
      process.exitCode = 1;
    } else {
      console.log(`referência ok (${expected.perf.sha256.slice(0, 12)}…)`);
    }
  }
}

const timing = await measureAll();
console.log(JSON.stringify(timing, null, 2));
if (mode === 'save') {
  mkdirSync(dirname(fileURLToPath(BASELINE)), { recursive: true });
  writeFileSync(BASELINE, JSON.stringify({
    recordedAt: new Date().toISOString(),
    node: process.version,
    note: 'Tempo de CPU com yieldEvery 0. Uma aquecimento e, se a primeira medida passar de 1,5 s, uma só amostra; senão a mediana de 5.',
    timing,
  }, null, 2));
}

async function measureAll() {
  const perfElements = cityElements(PERF).elements;
  const perfPoints = cityPoints(PERF);
  const chain = chainElements(PERF.chain, false);
  const open = await timeIt('buildOpen40', () => {
    buildRoadGraph(perfElements, { contract: false });
  }, { repeats: 5 });
  const contract = await timeIt('contract40', () => {
    const graph = buildRoadGraph(perfElements, { contract: true });
    if (!graph) throw new Error('grafo recusado');
  }, { repeats: 2 });
  const graph = buildRoadGraph(perfElements, { contract: true });
  const matrix = await timeIt('matrix100', async () => {
    const result = await buildRoadMatrix(perfPoints, graph, { yieldEvery: 0 });
    if (!result.streetPairs) throw new Error('matriz vazia');
  }, { repeats: 3 });
  const ids = [...graph.nodes.keys()];
  const astar = await timeIt('astar2000', () => {
    let found = 0;
    for (let index = 0; index < PERF.astarSamples; index += 1) {
      const path = shortestPath(graph, ids[index % ids.length], ids[(index * 17 + 3) % ids.length]);
      if (path) found += 1;
    }
    if (!found) throw new Error('A* não achou caminho');
  }, { repeats: 5 });
  const longChain = await timeIt('chain4000', () => {
    const contracted = buildRoadGraph(chain, { contract: true });
    if (!contracted || contracted.nodes.size !== 2) throw new Error('cadeia não contraiu às pontas');
  }, { repeats: 2 });
  return {
    buildOpen40: open,
    contract40: contract,
    matrix100: matrix,
    astar2000: astar,
    chain4000: longChain,
  };
}

async function timeIt(label, fn, { repeats = 5 } = {}) {
  await fn();
  const samples = [];
  for (let index = 0; index < repeats; index += 1) {
    const started = performance.now();
    await fn();
    samples.push(performance.now() - started);
    if (samples[0] > 1500) break;
  }
  const ordered = [...samples].sort((a, b) => a - b);
  const median = ordered[Math.floor(ordered.length / 2)];
  console.log(`${label}: mediana ${median.toFixed(1)} ms (${samples.length} amostra(s): ${samples.map((value) => value.toFixed(1)).join(', ')})`);
  return {
    medianMs: round(median),
    samplesMs: samples.map(round),
  };
}

function round(value) {
  return Math.round(value * 10) / 10;
}
