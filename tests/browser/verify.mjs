/**
 * Verificação no navegador. Não faz parte de `npm test`.
 * Uso: node tests/browser/verify.mjs
 * O Playwright é resolvido de PLAYWRIGHT_MODULE ou de /tmp/pw.
 */
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { OVERPASS_ENDPOINTS } from '../../js/overpass.js';
import { distanceToGeometryMeters, geometryDeviationMeters } from '../../js/polyline.js';

const rootUrl = process.env.APP_URL || 'http://127.0.0.1:4173/';
const subUrl = process.env.APP_SUB_URL || 'http://127.0.0.1:4174/caixeiro-irl/';
const shots = process.env.SHOT_DIR || '/opt/cursor/artifacts';

const chromium = await loadChromium();
const failures = [];
const notes = [];

function check(name, ok, detail = '') {
  if (ok) {
    console.log(`ok  ${name}`);
    return;
  }
  const line = detail ? `${name}: ${detail}` : name;
  failures.push(line);
  console.error(`falhou  ${line}`);
}

async function loadChromium() {
  const fromEnv = process.env.PLAYWRIGHT_MODULE;
  const candidates = [
    fromEnv,
    '/tmp/pw/node_modules/playwright/index.mjs',
  ].filter(Boolean);
  let last;
  for (const candidate of candidates) {
    try {
      const href = candidate.startsWith('/') || candidate.startsWith('file:')
        ? pathToFileURL(candidate).href
        : candidate;
      const mod = await import(href);
      return mod.chromium;
    } catch (error) {
      last = error;
    }
  }
  try {
    const mod = await import('playwright');
    return mod.chromium;
  } catch (error) {
    last = error;
  }
  throw new Error(`Playwright não encontrado: ${last}`);
}

function watch(page, bucket) {
  page.on('pageerror', (error) => {
    bucket.page.push(String(error?.stack || error));
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') bucket.console.push(msg.text());
  });
}

async function waitReady(page) {
  await page.waitForFunction(() => {
    const hook = window.__caixeiro;
    return hook && hook.points.length >= 8 && document.documentElement.dataset.mapReady === 'true';
  }, null, { timeout: 25000 });
}

async function setSlider(page, id, value) {
  await page.locator(`#${id}`).evaluate((input, next) => {
    input.value = String(next);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

const browser = await chromium.launch({
  headless: true,
  args: [
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
  ],
});

await mkdir(shots, { recursive: true });

const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  colorScheme: 'light',
  locale: 'pt-BR',
});
const page = await context.newPage();
const logs = { page: [], console: [] };
const requests = [];
watch(page, logs);
page.on('request', (request) => requests.push(request.url()));

try {
  await page.goto(rootUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitReady(page);
  await page.waitForTimeout(800);

  const boot = await page.evaluate(() => {
    const center = window.__caixeiro.map.getCenter();
    const credit = document.querySelector('.map-credit')?.textContent || '';
    return {
      lng: center.lng,
      lat: center.lat,
      zoom: window.__caixeiro.map.getZoom(),
      names: window.__caixeiro.points.map((point) => point.name),
      credit,
      fixHref: document.querySelector('.map-credit a[href*="fixthemap"]')?.href || '',
      themeButton: !!document.getElementById('theme-toggle'),
      procedural: !!document.getElementById('generate-map-btn'),
      worker: performance.getEntriesByType('resource').some((entry) => entry.name.includes('maplibre-gl-worker')),
    };
  });
  check('centro em Manhattan', Math.abs(boot.lng + 73.9855) < 0.05 && Math.abs(boot.lat - 40.758) < 0.05, JSON.stringify(boot));
  check('zoom inicial perto de 12', Math.abs(boot.zoom - 12) < 0.2, String(boot.zoom));
  check('preset de Manhattan', boot.names.includes('Times Square') && boot.names.includes('MoMA'));
  check('atribuição visível', boot.credit.includes('© OpenStreetMap contributors') && boot.credit.includes('OpenFreeMap') && boot.fixHref.includes('openstreetmap.org/fixthemap'), boot.credit);
  check('botão de tema existe', boot.themeButton);
  check('gerador procedural ausente', boot.procedural === false);
  check('worker do mapa na mesma origem', boot.worker);
  const loadProblems = [...logs.page, ...logs.console];
  const loadConsoleCount = logs.console.length;
  check('sem erro de console ao abrir em Nova York', loadProblems.length === 0, loadProblems.slice(0, 4).join(' | '));
  await page.screenshot({ path: `${shots}/desktop_manhattan.png` });

  const moved = await page.evaluate(() => {
    const before = window.__caixeiro.map.getCenter().toArray();
    const zoom = window.__caixeiro.map.getZoom();
    window.__caixeiro.map.panBy([140, -80], { duration: 0 });
    window.__caixeiro.map.zoomTo(zoom + 1, { duration: 0 });
    const after = window.__caixeiro.map.getCenter();
    return {
      changed: Math.abs(after.lng - before[0]) > 0.001 || Math.abs(after.lat - before[1]) > 0.001,
      zoomed: window.__caixeiro.map.getZoom() > zoom + 0.5,
    };
  });
  check('pan do mapa', moved.changed);
  check('zoom do mapa', moved.zoomed);
  await page.evaluate(() => {
    window.__caixeiro.map.jumpTo({ center: [-73.9855, 40.758], zoom: 12 });
  });

  const beforeSearch = await page.evaluate(() => window.__caixeiro.map.getCenter().lng);
  await page.fill('#place-search', 'Lisboa');
  try {
    await page.waitForFunction(() => {
      const list = document.getElementById('search-results');
      return list && !list.hidden && list.querySelector('button');
    }, null, { timeout: 20000 });
    await page.locator('#search-results button').first().click();
    await page.waitForFunction((previous) => Math.abs(window.__caixeiro.map.getCenter().lng - previous) > 1, beforeSearch, { timeout: 8000 });
    check('busca move a câmera', true);
  } catch (error) {
    const banner = await page.locator('.banner[data-kind="search"]').textContent().catch(() => '');
    notes.push(`busca: ${banner || error.message}`);
    check('busca move a câmera', false, banner || error.message);
  }

  await page.evaluate(() => window.__caixeiro.map.jumpTo({ center: [-73.9855, 40.758], zoom: 13 }));
  const beforeCount = await page.locator('#point-count').innerText();
  const box = await page.locator('#map').boundingBox();
  await page.mouse.click(box.x + box.width * 0.62, box.y + box.height * 0.42);
  await page.waitForTimeout(500);
  const afterCount = Number(await page.locator('#point-count').innerText());
  check('clique adiciona ponto', afterCount === Number(beforeCount) + 1, `${beforeCount} -> ${afterCount}`);

  await setSlider(page, 'iterations-slider', 2);
  await setSlider(page, 'ants-slider', 2);
  await setSlider(page, 'delay-slider', 40);
  await page.locator('#best-path-toggle').check();
  const simStarted = page.waitForFunction(() => window.__caixeiro.antCount() > 0, null, { timeout: 20000 });
  await page.click('#simulateBtn');
  await simStarted;
  await page.waitForFunction(() => !window.__caixeiro.running && document.getElementById('best-distance').textContent !== '—', null, { timeout: 30000 });
  const painted = await page.evaluate(() => {
    const ids = window.__caixeiro.edgeIds();
    let level = false;
    let best = false;
    for (const id of ids) {
      const state = window.__caixeiro.edgeState(id) || {};
      if ((state.level || 0) > 0) level = true;
      if (state.best) best = true;
    }
    return { edges: ids.length, level, best, ants: window.__caixeiro.antCount(), metric: document.getElementById('metric-label').textContent };
  });
  check('simulação cria arestas', painted.edges > 0, JSON.stringify(painted));
  check('feromônio no feature-state', painted.level, JSON.stringify(painted));
  check('melhor rota destacada', painted.best, JSON.stringify(painted));
  check('formigas posicionadas', painted.ants > 0, JSON.stringify(painted));
  check('métrica linha reta', painted.metric.includes('linha reta'));
  await page.screenshot({ path: `${shots}/desktop_simulacao.png` });

  await page.click('#isolate-toggle');
  check('isolar melhor rota', await page.getAttribute('#isolate-toggle', 'aria-pressed') === 'true');
  check('rótulo ver todas', (await page.locator('#isolate-label').innerText()).includes('Ver todas'));
  await page.click('#isolate-toggle');
  check('ver todas desfaz o isolamento', await page.getAttribute('#isolate-toggle', 'aria-pressed') === 'false');

  const drag = await page.evaluate(() => {
    const point = window.__caixeiro.points[0];
    const projected = window.__caixeiro.map.project([point.lng, point.lat]);
    return { x: projected.x, y: projected.y, lng: point.lng, lat: point.lat, id: point.id };
  });
  await page.mouse.move(box.x + drag.x, box.y + drag.y);
  await page.mouse.down();
  await page.mouse.move(box.x + drag.x + 70, box.y + drag.y + 40, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  const dragged = await page.evaluate((id) => {
    const point = window.__caixeiro.points.find((item) => item.id === id);
    return {
      lng: point.lng,
      lat: point.lat,
      best: document.getElementById('best-distance').textContent,
      edges: window.__caixeiro.edgeIds().length,
      running: window.__caixeiro.running,
    };
  }, drag.id);
  check('arrastar move o ponto', Math.abs(dragged.lng - drag.lng) > 0.0002 || Math.abs(dragged.lat - drag.lat) > 0.0002, JSON.stringify(dragged));
  check('arrastar zera a simulação', dragged.best === '—' && dragged.edges === 0 && dragged.running === false, JSON.stringify(dragged));

  const beforeSample = afterCount;
  await page.fill('#sample-count', '8');
  await page.click('#sample-btn');
  await page.waitForFunction((previous) => Number(document.getElementById('point-count').textContent) > previous, beforeSample);
  const sampled = Number(await page.locator('#point-count').innerText());
  check('sorteio na área visível', sampled >= beforeSample + 8, `${beforeSample} -> ${sampled}`);
  const warning = await page.locator('#perf-warning').innerText();
  check('aviso de desempenho', sampled >= 16 && /mais lenta/i.test(warning) && await page.locator('#perf-warning').isVisible(), warning);

  await setSlider(page, 'iterations-slider', 400);
  await setSlider(page, 'delay-slider', 300);
  await page.click('#simulateBtn');
  await page.waitForFunction(() => window.__caixeiro.running === true, null, { timeout: 10000 });
  const tokenRunning = await page.evaluate(() => window.__caixeiro.token);
  await page.selectOption('#preset-select', 'rio');
  await page.click('#preset-btn');
  await page.waitForFunction(() => window.__caixeiro.points.some((point) => point.name.includes('Cristo')), null, { timeout: 10000 });
  await page.waitForTimeout(400);
  const cancelled = await page.evaluate((previous) => ({
    running: window.__caixeiro.running,
    token: window.__caixeiro.token,
    names: window.__caixeiro.points.map((point) => point.name),
    live: document.getElementById('live-status').textContent,
  }), tokenRunning);
  check('preset no meio da simulação troca os pontos', cancelled.names.some((name) => name.includes('Cristo')));
  check('preset cancela a corrida anterior', cancelled.running === false && cancelled.token > tokenRunning, JSON.stringify(cancelled));

  await setSlider(page, 'iterations-slider', 1);
  await setSlider(page, 'ants-slider', 1);
  await setSlider(page, 'delay-slider', 20);
  await page.locator('#full-speed-toggle').check();
  await page.click('#simulateBtn');
  await page.waitForFunction(() => !window.__caixeiro.running && document.getElementById('best-distance').textContent !== '—', null, { timeout: 20000 });
  await page.click('#resetBtn');
  const reset = await page.evaluate(() => ({
    best: document.getElementById('best-distance').textContent,
    iteration: document.getElementById('iteration').textContent,
    edges: window.__caixeiro.edgeIds().length,
    points: window.__caixeiro.points.length,
    ants: window.__caixeiro.antCount(),
  }));
  check('reiniciar limpa o estado visual', reset.best === '—' && reset.iteration === '0' && reset.edges === 0 && reset.ants === 0, JSON.stringify(reset));
  check('reiniciar conserva os pontos', reset.points >= 2, JSON.stringify(reset));

  await page.route('**/router.project-osrm.org/**', (route) => route.abort('failed'));
  await page.locator('#metric-osrm').check();
  await page.click('#simulateBtn');
  await page.waitForFunction(() => !window.__caixeiro.running && document.getElementById('best-distance').textContent !== '—', null, { timeout: 20000 });
  const fallback = await page.evaluate(() => ({
    metric: document.getElementById('metric-label').textContent,
    radio: document.querySelector('input[name="metric"]:checked')?.value,
    banner: document.querySelector('.banner[data-kind="route"]')?.textContent || '',
    hook: window.__caixeiro.metric,
  }));
  check('OSRM indisponível cai para haversine', fallback.metric.includes('linha reta') && fallback.hook === 'haversine' && /haversine|linha reta/i.test(fallback.banner), JSON.stringify(fallback));
  check('opção de ruas permanece marcada', fallback.radio === 'osrm');

  await page.evaluate(() => window.__caixeiro.map.jumpTo({ center: [-73.9855, 40.758], zoom: 15 }));
  await page.selectOption('#poi-category', 'cafe');
  const overpassPattern = new RegExp(OVERPASS_ENDPOINTS.map((url) => url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'));
  const cafeFixture = {
    version: 0.6,
    generator: 'Overpass API',
    elements: [
      { type: 'node', id: 101, lat: 40.7581, lon: -73.9856, tags: { amenity: 'cafe', name: 'Café da Broadway' } },
      { type: 'node', id: 102, lat: 40.7592, lon: -73.9842, tags: { amenity: 'cafe', name: 'Joe Coffee' } },
      { type: 'node', id: 103, lat: 40.7568, lon: -73.9868, tags: { amenity: 'cafe', name: 'Blue Bottle' } },
      { type: 'node', id: 104, lat: 40.7575, lon: -73.9835, tags: { amenity: 'cafe' } },
      { type: 'way', id: 205, center: { lat: 40.7601, lon: -73.9871 }, tags: { amenity: 'cafe', name: 'Cafeteria do Parque' } },
    ],
  };
  let overpassMode = 'status502';
  let overpassHits = 0;
  await page.route(overpassPattern, async (route) => {
    overpassHits += 1;
    if (overpassMode === 'status502') {
      await route.fulfill({ status: 502, contentType: 'text/plain', body: 'Gateway Timeout' });
      return;
    }
    if (overpassMode === 'live') {
      await route.continue();
      return;
    }
    if (overpassMode === 'remark') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          remark: 'runtime error: Query timed out in "query" at line 1.',
          elements: [],
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(cafeFixture),
    });
  });

  const poiBefore = await page.evaluate(() => window.__caixeiro.points.length);
  await page.click('#poi-btn');
  await page.waitForFunction(() => !document.getElementById('poi-btn').textContent.includes('Buscando'), null, { timeout: 20000 });
  const failed502 = await page.evaluate(() => ({
    banner: document.querySelector('.banner[data-kind="poi"]')?.textContent || '',
    count: window.__caixeiro.points.length,
    button: document.getElementById('simulateBtn').disabled,
  }));
  check('Overpass 502 mostra falha', /Não foi possível buscar POIs/.test(failed502.banner) && !/Nenhum lugar/i.test(failed502.banner), failed502.banner);
  check('Overpass 502 não adiciona ponto', failed502.count === poiBefore, `${poiBefore} -> ${failed502.count}`);
  check('Overpass 502 deixa o restante usável', failed502.button === false);
  check('Overpass 502 consulta os endpoints', overpassHits === 1, String(overpassHits));

  overpassMode = 'success';
  const hitsBeforeSuccess = overpassHits;
  await page.click('#poi-btn');
  await page.waitForFunction(() => window.__caixeiro.points.some((point) => point.name === 'Café da Broadway'), null, { timeout: 20000 });
  const poiNames = ['Café da Broadway', 'Joe Coffee', 'Blue Bottle', 'Café sem nome', 'Cafeteria do Parque'];
  const placed = await page.evaluate(async () => {
    const list = document.getElementById('point-list').innerText;
    const model = window.__caixeiro.points.map((point) => point.name);
    const data = await window.__caixeiro.map.getSource('points').getData();
    const onMap = (data.features || []).map((feature) => feature.properties?.name);
    return { list, model, onMap };
  });
  check('POIs do fixture entram na lista', poiNames.every((name) => placed.list.includes(name)), placed.list);
  check('POIs do fixture entram no mapa', poiNames.every((name) => placed.onMap.includes(name)), placed.onMap.join(', '));
  check('POIs do fixture aumentam a contagem', placed.model.filter((name) => poiNames.includes(name)).length === poiNames.length);
  check('fixture do Overpass fez uma consulta', overpassHits === hitsBeforeSuccess + 1, String(overpassHits));
  await page.locator('.point-name', { hasText: 'Café da Broadway' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${shots}/desktop_pois.png` });

  const hitsCached = overpassHits;
  const countCached = placed.model.length;
  await page.click('#poi-btn');
  await page.waitForFunction(() => !document.getElementById('poi-btn').textContent.includes('Buscando'), null, { timeout: 20000 });
  const afterCache = await page.evaluate(() => window.__caixeiro.points.length);
  check('segunda busca de POIs usa cache', overpassHits === hitsCached && afterCache === countCached, `hits ${overpassHits} pontos ${afterCache}`);

  await page.selectOption('#poi-category', 'school');
  overpassMode = 'remark';
  const hitsBeforeRemark = overpassHits;
  await page.click('#poi-btn');
  await page.waitForFunction(() => !document.getElementById('poi-btn').textContent.includes('Buscando'), null, { timeout: 20000 });
  const remark = await page.evaluate(() => document.querySelector('.banner[data-kind="poi"]')?.textContent || '');
  check('remark do Overpass mostra falha', /Não foi possível buscar POIs/.test(remark) && !/Nenhum lugar/i.test(remark), remark);
  check('remark do Overpass consultou a rede', overpassHits === hitsBeforeRemark + 1, String(overpassHits));
  await page.click('#poi-btn');
  await page.waitForFunction(() => !document.getElementById('poi-btn').textContent.includes('Buscando'), null, { timeout: 20000 });
  const remarkAgain = await page.evaluate(() => document.querySelector('.banner[data-kind="poi"]')?.textContent || '');
  check('remark do Overpass não entra no cache', overpassHits === hitsBeforeRemark + 2 && !/Nenhum lugar/i.test(remarkAgain), `${overpassHits} ${remarkAgain}`);

  overpassMode = 'live';
  await page.selectOption('#poi-category', 'museum');
  const realResponse = page.waitForResponse((response) => /overpass/i.test(response.url()), { timeout: 20000 }).catch((error) => error);
  await page.click('#poi-btn');
  await page.waitForFunction(() => !document.getElementById('poi-btn').textContent.includes('Buscando'), null, { timeout: 20000 });
  const realResult = await realResponse;
  if (typeof realResult?.status === 'function') {
    const body = await realResult.text().catch(() => '');
    notes.push(`Overpass real no navegador: HTTP ${realResult.status()} ${realResult.url()} ${body.replace(/\s+/g, ' ').trim().slice(0, 180)}`);
  } else {
    notes.push(`Overpass real no navegador: ${String(realResult?.message || realResult).slice(0, 240)}`);
  }

  const themeBefore = await page.evaluate(() => window.__caixeiro.style());
  const styleWait = page.waitForRequest((request) => request.url().includes('tiles.openfreemap.org/styles/'), { timeout: 15000 });
  await page.click('#theme-toggle');
  const styleRequest = await styleWait.catch(() => null);
  await page.waitForFunction((previous) => window.__caixeiro.style() !== previous, themeBefore, { timeout: 10000 });
  const theme = await page.evaluate(() => ({
    style: window.__caixeiro.style(),
    meta: document.querySelector('meta[name="color-scheme"]').content,
    label: document.getElementById('theme-toggle').innerText,
  }));
  check('tema escuro troca o mapa', theme.style === 'dark' && theme.meta === 'dark', JSON.stringify(theme));
  check('pedido do estilo escuro', !!styleRequest && styleRequest.url().includes('/styles/dark'), styleRequest?.url() || '');
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${shots}/desktop_tema_escuro.png` });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  const mobile = await page.evaluate(() => {
    const map = document.querySelector('.map-wrap').getBoundingClientRect();
    const panel = document.querySelector('.panel').getBoundingClientRect();
    return {
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
      body: document.body.scrollWidth,
      mapTop: map.top,
      mapHeight: map.height,
      panelTop: panel.top,
      mapUsable: map.height > 180 && map.width > 300,
    };
  });
  check('mobile sem scroll horizontal', mobile.scroll <= mobile.client + 1 && mobile.body <= mobile.client + 1, JSON.stringify(mobile));
  check('mobile mapa acima do painel', mobile.panelTop >= mobile.mapTop + mobile.mapHeight - 2, JSON.stringify(mobile));
  check('mobile mapa utilizável', mobile.mapUsable, JSON.stringify(mobile));
  await page.screenshot({ path: `${shots}/mobile_mapa.png` });
  await page.locator('#painel').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${shots}/mobile_painel.png`, fullPage: true });

  const pageProblems = logs.page.filter((line) => !/favicon/i.test(line));
  check('sem exceção não tratada', pageProblems.length === 0, pageProblems.slice(0, 4).join(' | '));
  const lateConsole = logs.console.slice(loadConsoleCount);
  if (lateConsole.length) notes.push(`console depois da abertura: ${lateConsole.slice(0, 4).join(' | ')}`);
} catch (error) {
  failures.push(`exceção: ${error.stack || error}`);
  console.error(error);
  await page.screenshot({ path: `${shots}/desktop_falha.png` }).catch(() => {});
}

await context.close();

await verifyStreets(browser, shots);

async function verifyStreets(browser, shotDir) {
  const fixture = readFileSync(new URL('../fixtures/midtown-roads.json', import.meta.url), 'utf8');
  const probe = await probeOverpass();
  notes.push(`Overpass ao vivo na verificação: ${probe}`);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
    locale: 'pt-BR',
  });
  const page = await context.newPage();
  const streetLogs = { page: [], console: [] };
  watch(page, streetLogs);
  let roadMode = 'fixture';
  let osrmMode = 'real';
  await page.route(/overpass/i, async (route) => {
    const body = decodeURIComponent(route.request().postData() || '');
    if (!body.includes('highway')) {
      await route.continue();
      return;
    }
    if (roadMode === 'fixture') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: fixture });
      return;
    }
    await route.fulfill({ status: 502, contentType: 'text/plain', body: 'bad gateway' });
  });
  await page.route(/router\.project-osrm\.org/i, async (route) => {
    if (osrmMode === 'real') {
      await route.continue();
      return;
    }
    if (osrmMode === 'mock') {
      await fulfillOsrm(route);
      return;
    }
    await route.abort('failed');
  });

  const corners = [
    { name: 'Sudoeste', lng: -73.9878881, lat: 40.7547554 },
    { name: 'Sudeste', lng: -73.9827118, lat: 40.7567712 },
    { name: 'Centro', lng: -73.9855335, lat: 40.7579634 },
    { name: 'Norte', lng: -73.9840983, lat: 40.7614503 },
  ];

  try {
    await page.goto(rootUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitReady(page);
    await armCorners(page, corners);
    await page.locator('#metric-osrm').check();
    await setSlider(page, 'iterations-slider', 2);
    await setSlider(page, 'ants-slider', 2);
    await setSlider(page, 'delay-slider', 280);
    const antsSeen = page.waitForFunction(() => window.__caixeiro.antCount() > 0, null, { timeout: 20000 });
    await page.click('#simulateBtn');
    await antsSeen;
    const samples = [];
    for (let index = 0; index < 6; index += 1) {
      samples.push(await page.evaluate(() => ({
        ants: window.__caixeiro.antPositions(),
        edges: window.__caixeiro.edgeIds().map((id) => window.__caixeiro.edgeGeometry(id)),
      })));
      await page.waitForTimeout(90);
    }
    await page.screenshot({ path: `${shotDir}/desktop_ruas.png` });
    await page.waitForFunction(() => !window.__caixeiro.running && document.getElementById('best-distance').textContent !== '—', null, { timeout: 30000 });
    const osm = await page.evaluate(async () => {
      const bestData = await window.__caixeiro.map.getSource('best-route').getData();
      const edges = window.__caixeiro.edgeIds().map((id) => window.__caixeiro.edgeGeometry(id));
      let level = false;
      let best = false;
      for (const id of window.__caixeiro.edgeIds()) {
        const state = window.__caixeiro.edgeState(id) || {};
        if ((state.level || 0) > 0) level = true;
        if (state.best) best = true;
      }
      return {
        metric: document.getElementById('metric-label').textContent,
        source: document.getElementById('road-source').textContent,
        hook: window.__caixeiro.metric,
        edges,
        best: bestData.features?.[0]?.geometry || null,
        level,
        bestState: best,
      };
    });
    const bentEdges = osm.edges.filter((geometry) => geometryDeviationMeters(geometry) > 25);
    let onStreet = 0;
    let midStreet = 0;
    for (const sample of samples) {
      for (const ant of sample.ants) {
        const distance = Math.min(...sample.edges.map((geometry) => distanceToGeometryMeters(ant.lng, ant.lat, geometry)));
        if (distance < 8) onStreet += 1;
        const awayFromCorners = corners.every((corner) => {
          const dx = (ant.lng - corner.lng) * 85000;
          const dy = (ant.lat - corner.lat) * 111000;
          return Math.hypot(dx, dy) > 18;
        });
        if (distance < 8 && awayFromCorners) midStreet += 1;
      }
    }
    check('malha OSM na barra de estado', osm.metric.includes('malha OSM') && osm.source.includes('ordem: malha OSM') && osm.hook === 'osm', JSON.stringify({ metric: osm.metric, source: osm.source, hook: osm.hook }));
    check('arestas da malha não são retas', bentEdges.length > 0, `curvas ${bentEdges.length}`);
    check('melhor rota da malha acompanha a rua', geometryDeviationMeters(osm.best) > 25, JSON.stringify(osm.best?.type));
    check('formiga permanece na polilinha', onStreet > 0 && midStreet > 0, `sobre ${onStreet}, no meio ${midStreet}`);
    check('feromônio da malha no feature-state', osm.level && osm.bestState);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    const mobile = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
      body: document.body.scrollWidth,
      mapTop: document.querySelector('.map-wrap').getBoundingClientRect().top,
      mapHeight: document.querySelector('.map-wrap').getBoundingClientRect().height,
      panelTop: document.querySelector('.panel').getBoundingClientRect().top,
    }));
    check('ruas no mobile sem scroll horizontal', mobile.scroll <= mobile.client + 1 && mobile.body <= mobile.client + 1, JSON.stringify(mobile));
    check('ruas no mobile com o mapa acima do painel', mobile.panelTop >= mobile.mapTop + mobile.mapHeight - 2, JSON.stringify(mobile));
    await page.screenshot({ path: `${shotDir}/mobile_ruas.png` });
    await page.setViewportSize({ width: 1440, height: 900 });

    roadMode = 'down';
    osrmMode = 'real';
    await dropRoadCache(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitReady(page);
    await armCorners(page, corners);
    await page.locator('#metric-osrm').check();
    await setSlider(page, 'iterations-slider', 1);
    await setSlider(page, 'ants-slider', 1);
    await setSlider(page, 'delay-slider', 40);
    await page.locator('#full-speed-toggle').check();
    await page.click('#simulateBtn');
    await page.waitForFunction(() => !window.__caixeiro.running && document.getElementById('best-distance').textContent !== '—', null, { timeout: 45000 });
    let osrm = await roadStatus(page);
    if (osrm.hook !== 'osrm') {
      notes.push(`OSRM real não assumiu a métrica: ${JSON.stringify({ metric: osrm.metric, source: osrm.source, hook: osrm.hook, banner: osrm.banner })}`);
      osrmMode = 'mock';
      await dropRoadCache(page);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitReady(page);
      await armCorners(page, corners);
      await page.locator('#metric-osrm').check();
      await setSlider(page, 'iterations-slider', 1);
      await setSlider(page, 'ants-slider', 1);
      await setSlider(page, 'delay-slider', 20);
      await page.locator('#full-speed-toggle').check();
      await page.click('#simulateBtn');
      await page.waitForFunction(() => !window.__caixeiro.running && document.getElementById('best-distance').textContent !== '—', null, { timeout: 20000 });
      osrm = await roadStatus(page);
    }
    const osrmBent = osrm.edges.filter((geometry) => geometryDeviationMeters(geometry) > 25);
    check('fallback OSRM na barra de estado', osrm.metric.includes('ruas via OSRM') && /OSRM/.test(osrm.source) && osrm.hook === 'osrm' && /OSRM/.test(osrm.banner), JSON.stringify({ metric: osrm.metric, source: osrm.source, banner: osrm.banner }));
    check('geometria do OSRM não é reta', osrmBent.length > 0, `curvas ${osrmBent.length}`);
    await page.screenshot({ path: `${shotDir}/desktop_ruas_osrm.png` });

    roadMode = 'down';
    osrmMode = 'abort';
    await dropRoadCache(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitReady(page);
    await armCorners(page, corners);
    await page.locator('#metric-osrm').check();
    await setSlider(page, 'iterations-slider', 1);
    await setSlider(page, 'ants-slider', 1);
    await setSlider(page, 'delay-slider', 20);
    await page.locator('#full-speed-toggle').check();
    await page.click('#simulateBtn');
    await page.waitForFunction(() => !window.__caixeiro.running && document.getElementById('best-distance').textContent !== '—', null, { timeout: 20000 });
    const straight = await roadStatus(page);
    const straightEdges = straight.edges.every((geometry) => geometry?.type === 'LineString' && geometry.coordinates.length === 2);
    check('malha e OSRM indisponíveis caem para haversine', straight.metric.includes('linha reta') && straight.hook === 'haversine' && /linha reta|haversine/i.test(straight.banner) && /linha reta/.test(straight.source), JSON.stringify(straight));
    check('queda para haversine desenha retas', straightEdges, `arestas ${straight.edges.length}`);
    check('opção de ruas continua marcada no fallback', straight.radio === 'osrm');
  } catch (error) {
    failures.push(`ruas: ${error.stack || error}`);
    console.error(error);
    await page.screenshot({ path: `${shotDir}/desktop_ruas_falha.png` }).catch(() => {});
  }

  const streetProblems = streetLogs.page.filter((line) => !/favicon/i.test(line));
  check('ruas sem exceção não tratada', streetProblems.length === 0, streetProblems.slice(0, 4).join(' | '));
  await context.close();
}

async function armCorners(page, corners) {
  await page.click('#clear-btn');
  await page.waitForFunction(() => window.__caixeiro.points.length === 0);
  for (const corner of corners) {
    await page.evaluate((point) => window.__caixeiro.place(point.lng, point.lat, point.name), corner);
  }
  await page.waitForFunction(() => window.__caixeiro.points.length === 4);
  await page.evaluate(() => window.__caixeiro.map.jumpTo({ center: [-73.9848, 40.7581], zoom: 15.1 }));
  await page.waitForTimeout(300);
}

async function dropRoadCache(page) {
  await page.evaluate(() => {
    localStorage.removeItem('caixeiro-irl-roads-v1');
    sessionStorage.clear();
  });
}

async function roadStatus(page) {
  return page.evaluate(async () => {
    const edges = window.__caixeiro.edgeIds().map((id) => window.__caixeiro.edgeGeometry(id));
    return {
      metric: document.getElementById('metric-label').textContent,
      source: document.getElementById('road-source').textContent,
      hook: window.__caixeiro.metric,
      banner: document.querySelector('.banner[data-kind="route"]')?.textContent || '',
      radio: document.querySelector('input[name="metric"]:checked')?.value,
      edges,
    };
  });
}

async function fulfillOsrm(route) {
  const url = route.request().url();
  if (url.includes('/table/')) {
    const coordPart = url.split('/driving/')[1].split('?')[0];
    const size = coordPart.split(';').length;
    const distances = Array.from({ length: size }, (_, row) => (
      Array.from({ length: size }, (_, column) => (row === column ? 0 : 900))
    ));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 'Ok', distances }),
    });
    return;
  }
  const coordPart = url.split('/driving/')[1].split('?')[0];
  const [first, second] = coordPart.split(';').map((item) => item.split(',').map(Number));
  const mid = [(first[0] + second[0]) / 2 + 0.0014, (first[1] + second[1]) / 2 + 0.0004];
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      code: 'Ok',
      routes: [{
        distance: 900,
        geometry: { type: 'LineString', coordinates: [first, mid, second] },
      }],
    }),
  });
}

async function probeOverpass() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch('https://lz4.overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: `data=${encodeURIComponent('[out:json][timeout:5];way["highway"="residential"](40.757,-73.986,40.759,-73.984);out tags 1;')}`,
      signal: controller.signal,
    });
    const text = await response.text();
    return `HTTP ${response.status} ${text.replace(/\s+/g, ' ').trim().slice(0, 160)}`;
  } catch (error) {
    return `${error?.name || 'erro'}: ${error?.message || error}`;
  } finally {
    clearTimeout(timer);
  }
}


const subContext = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'pt-BR' });
const sub = await subContext.newPage();
const subLogs = { page: [], console: [] };
const subRequests = [];
watch(sub, subLogs);
sub.on('request', (request) => subRequests.push(new URL(request.url())));
try {
  const response = await sub.goto(subUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  check('subdiretório responde', response && response.ok(), String(response?.status()));
  await waitReady(sub);
  const bad = subRequests.filter((url) => {
    if (url.origin !== 'http://127.0.0.1:4174') return false;
    return url.pathname.startsWith('/js/') || url.pathname.startsWith('/vendor/') || url.pathname.startsWith('/data/') || url.pathname === '/style.css';
  });
  const worker = subRequests.some((url) => url.pathname === '/caixeiro-irl/vendor/maplibre-gl-worker.js');
  check('subdiretório não pede a raiz do site', bad.length === 0, bad.map((url) => url.pathname).join(', '));
  check('worker do subdiretório', worker);
  const subNoise = [...subLogs.page, ...subLogs.console].filter((line) => !/favicon/i.test(line));
  check('subdiretório sem erro de console', subNoise.length === 0, subNoise.slice(0, 4).join(' | '));
} catch (error) {
  failures.push(`subdiretório: ${error.message}`);
  console.error(error);
}
await subContext.close();
await browser.close();

if (notes.length) console.log(`notas:\n${notes.join('\n')}`);
if (failures.length) {
  console.error(`\n${failures.length} falha(s)`);
  process.exit(1);
}
console.log('verificação do navegador concluída');
