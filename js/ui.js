import { formatKm } from './geo.js';
import { PERF_FROM } from './places.js';

export function createUI() {
  const $ = (id) => document.getElementById(id);
  const handlers = {};
  const banners = $('banners');
  const themeButton = $('theme-toggle');
  const isolateButton = $('isolate-toggle');
  const searchResults = $('search-results');

  const fields = {
    delay: $('delay-slider'),
    alpha: $('alpha-slider'),
    beta: $('beta-slider'),
    iterations: $('iterations-slider'),
    ants: $('ants-slider'),
    evaporation: $('evaporation-slider'),
    pheromone: $('pheromone-slider'),
    best: $('best-path-toggle'),
    full: $('full-speed-toggle'),
  };

  const outputs = {
    delay: $('delay-value'),
    alpha: $('alpha-value'),
    beta: $('beta-value'),
    iterations: $('iterations-value'),
    ants: $('ants-value'),
    evaporation: $('evaporation-value'),
    pheromone: $('pheromone-value'),
  };

  function emit(name, ...args) {
    handlers[name]?.(...args);
  }

  function formatSlider(name) {
    const input = fields[name];
    const value = Number(input.value);
    if (name === 'delay') outputs[name].textContent = `${value.toLocaleString('pt-BR')} ms`;
    else outputs[name].textContent = value.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
    return value;
  }

  function bindSlider(name, key) {
    fields[name].addEventListener('input', () => {
      emit('param', key, formatSlider(name));
    });
    formatSlider(name);
  }

  bindSlider('delay', 'delay');
  bindSlider('alpha', 'alpha');
  bindSlider('beta', 'beta');
  bindSlider('iterations', 'iterations');
  bindSlider('ants', 'ants');
  bindSlider('evaporation', 'evaporation');
  bindSlider('pheromone', 'pheromone');

  fields.best.addEventListener('change', () => emit('param', 'reinforcement', fields.best.checked));
  fields.full.addEventListener('change', () => emit('param', 'fullSpeed', fields.full.checked));

  $('simulateBtn').addEventListener('click', () => emit('simulate'));
  $('resetBtn').addEventListener('click', () => emit('reset'));
  $('sample-btn').addEventListener('click', () => emit('sample'));
  $('clear-btn').addEventListener('click', () => emit('clear'));
  $('poi-btn').addEventListener('click', () => emit('poi'));
  $('preset-btn').addEventListener('click', () => emit('preset', $('preset-select').value));
  isolateButton.addEventListener('click', () => emit('isolate'));

  const searchForm = $('search-form');
  const searchInput = $('place-search');
  searchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    emit('search', searchInput.value, true);
  });
  searchInput.addEventListener('input', () => emit('search', searchInput.value, false));

  document.querySelectorAll('input[name="metric"]').forEach((input) => {
    input.addEventListener('change', () => {
      if (input.checked) emit('metric', input.value);
    });
  });

  function systemScheme() {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function storedScheme() {
    try {
      const value = localStorage.getItem('color-scheme');
      return value === 'light' || value === 'dark' ? value : null;
    } catch {
      return null;
    }
  }

  function renderedScheme() {
    return storedScheme() || systemScheme();
  }

  function syncThemeButton() {
    themeButton.setAttribute('aria-pressed', storedScheme() ? 'true' : 'false');
  }

  function applyRendered(next) {
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (next === systemScheme()) {
      try {
        localStorage.removeItem('color-scheme');
      } catch {
        /* segue sem gravar */
      }
      if (meta) meta.content = 'light dark';
    } else {
      try {
        localStorage.setItem('color-scheme', next);
      } catch {
        /* segue sem gravar */
      }
      if (meta) meta.content = next;
    }
    syncThemeButton();
    emit('theme', renderedScheme());
  }

  syncThemeButton();
  themeButton.addEventListener('click', () => {
    applyRendered(renderedScheme() === 'dark' ? 'light' : 'dark');
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (storedScheme()) return;
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta && meta.content !== 'light dark') meta.content = 'light dark';
    syncThemeButton();
    emit('theme', renderedScheme());
  });

  window.addEventListener('storage', (event) => {
    if (event.key !== 'color-scheme') return;
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (!meta) return;
    meta.content = event.newValue === 'light' || event.newValue === 'dark' ? event.newValue : 'light dark';
    syncThemeButton();
    emit('theme', renderedScheme());
  });

  return {
    on(name, fn) {
      handlers[name] = fn;
    },
    params() {
      return {
        alpha: Number(fields.alpha.value),
        beta: Number(fields.beta.value),
        rho: Number(fields.evaporation.value),
        Q: Number(fields.pheromone.value),
        numAnts: Number(fields.ants.value),
        maxIterations: Number(fields.iterations.value),
        iterationDelay: Number(fields.delay.value) * 1.5,
        delayMs: Number(fields.delay.value),
        bestPathReinforcement: fields.best.checked,
        isFullSpeed: fields.full.checked,
      };
    },
    setAnts(count) {
      const ants = Math.max(1, Math.min(100, count));
      fields.ants.value = String(ants);
      formatSlider('ants');
    },
    sampleCount() {
      const count = Number($('sample-count').value);
      if (!Number.isFinite(count)) return 8;
      return Math.max(1, Math.min(100, Math.round(count)));
    },
    poiCategory() {
      return $('poi-category').value;
    },
    metricMode() {
      return document.querySelector('input[name="metric"]:checked')?.value || 'haversine';
    },
    presetId() {
      return $('preset-select').value;
    },
    setPresets(list, selected) {
      const select = $('preset-select');
      select.replaceChildren();
      for (const item of list) {
        const option = document.createElement('option');
        option.value = item.id;
        option.textContent = item.name;
        if (item.id === selected) option.selected = true;
        select.append(option);
      }
    },
    setRunning(running) {
      const button = $('simulateBtn');
      button.disabled = running;
      button.textContent = running ? 'Executando…' : 'Simular';
      document.documentElement.dataset.sim = running ? 'run' : 'idle';
    },
    setPoiBusy(busy) {
      const button = $('poi-btn');
      button.disabled = busy;
      button.textContent = busy ? 'Buscando…' : 'Buscar POIs na área visível';
    },
    setIteration(value) {
      $('iteration').textContent = String(value);
    },
    setBest(km) {
      $('best-distance').textContent = `${formatKm(km)} km`;
    },
    hasResult() {
      return $('best-distance').textContent !== '—';
    },
    resetStats() {
      $('iteration').textContent = '0';
      $('best-distance').textContent = '—';
    },
    setMetric(metric) {
      const label = $('metric-label');
      const source = $('road-source');
      const report = typeof metric === 'string' ? { source: metric, chosen: metric === 'haversine' } : (metric || { source: 'haversine', chosen: true });
      const kind = report.source || 'haversine';
      if (kind === 'haversine' && report.chosen) {
        label.textContent = 'linha reta';
        document.documentElement.dataset.metric = 'haversine';
        source.hidden = true;
        source.textContent = '';
        return;
      }
      if (kind === 'osrm' && !report.reason && !report.distances) {
        label.textContent = 'ruas';
        document.documentElement.dataset.metric = 'osrm';
        source.hidden = false;
        source.textContent = 'ordem: malha OSM → OSRM → linha reta';
        return;
      }
      if (kind === 'osm') {
        label.textContent = 'ruas (malha OSM)';
        document.documentElement.dataset.metric = 'osm';
        source.hidden = false;
        source.textContent = report.partial
          ? 'ordem: malha OSM, com ligações em linha reta'
          : 'ordem: malha OSM';
        return;
      }
      if (kind === 'osrm') {
        label.textContent = 'ruas via OSRM';
        document.documentElement.dataset.metric = 'osrm';
        source.hidden = false;
        source.textContent = report.reason === 'area'
          ? 'ordem: área acima de 3 km → OSRM'
          : 'ordem: malha indisponível → OSRM';
        return;
      }
      label.textContent = 'linha reta';
      document.documentElement.dataset.metric = 'haversine';
      source.hidden = false;
      source.textContent = report.reason === 'area-both'
        ? 'ordem: área acima de 3 km → OSRM indisponível → linha reta'
        : 'ordem: malha indisponível → OSRM indisponível → linha reta';
    },
    setRoadProgress(text) {
      const source = $('road-source');
      source.hidden = false;
      source.textContent = text;
    },
    setProgress(fraction, label) {
      if (fraction !== null) {
        const percent = Math.round(Math.min(Math.max(fraction, 0), 1) * 100);
        $('progress-bar').style.width = `${percent}%`;
        $('progress-track').setAttribute('aria-valuenow', String(percent));
        $('progress-percent').textContent = `${percent}%`;
      }
      if (label) $('progress-stage').textContent = label;
    },
    setBusy(busy) {
      $('progress-spinner').hidden = !busy;
    },
    setMapStage(text) {
      const pill = $('build-pill');
      pill.hidden = !text;
      if (text) $('build-stage').textContent = text;
    },
    logActivity(message, level = 'info') {
      const log = $('activity-log');
      const item = document.createElement('li');
      const stamp = document.createElement('span');
      stamp.className = 'log-time';
      stamp.textContent = new Date().toLocaleTimeString('pt-BR');
      const text = document.createElement('span');
      text.textContent = message;
      if (level !== 'info') text.className = `log-${level}`;
      item.append(stamp, text);
      log.appendChild(item);
      while (log.children.length > MAX_LOG_ENTRIES) log.firstElementChild.remove();
      scheduleLogScroll(log);
    },
    setIsolate(on) {
      isolateButton.setAttribute('aria-pressed', on ? 'true' : 'false');
      $('isolate-label').textContent = on ? 'Ver todas' : 'Só a melhor rota';
      document.documentElement.dataset.isolate = on ? 'on' : 'off';
    },
    isIsolate() {
      return isolateButton.getAttribute('aria-pressed') === 'true';
    },
    setLive(text) {
      $('live-status').textContent = text;
    },
    setSpan(km) {
      $('span-km').textContent = pointsSpan(km);
    },
    renderPoints(points) {
      $('point-count').textContent = String(points.length);
      const list = $('point-list');
      list.replaceChildren();
      if (!points.length) {
        const empty = document.createElement('li');
        empty.className = 'point-empty';
        empty.textContent = 'Nenhum ponto ainda. Clique no mapa, carregue um preset ou sorteie.';
        list.append(empty);
        return;
      }
      for (const point of points) {
        const item = document.createElement('li');
        const name = document.createElement('span');
        name.className = 'point-name';
        name.textContent = point.name;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'quiet tiny';
        button.textContent = 'Remover';
        const hidden = document.createElement('span');
        hidden.className = 'visually-hidden';
        hidden.textContent = ` ${point.name}`;
        button.append(hidden);
        button.addEventListener('click', () => emit('remove', point.id));
        item.append(name, button);
        list.append(item);
      }
    },
    setPerformance(count) {
      const warning = $('perf-warning');
      if (count < PERF_FROM) {
        warning.hidden = true;
        warning.textContent = '';
        return;
      }
      const edges = (count * (count - 1)) / 2;
      warning.hidden = false;
      warning.textContent = `Há ${count} pontos e ${edges.toLocaleString('pt-BR')} arestas. Muitas arestas podem pesar no navegador e a simulação fica mais lenta. Você pode continuar.`;
    },
    banner(kind, message) {
      let box = banners.querySelector(`[data-kind="${kind}"]`);
      if (!box) {
        box = document.createElement('div');
        box.className = 'banner';
        box.dataset.kind = kind;
        box.setAttribute('role', 'alert');
        const text = document.createElement('p');
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'quiet tiny';
        close.textContent = 'Fechar';
        const names = {
          tiles: 'do mapa',
          search: 'da busca',
          poi: 'dos pontos de interesse',
          route: 'das rotas',
          points: 'dos pontos',
        };
        close.setAttribute('aria-label', `Fechar aviso ${names[kind] || ''}`.trim());
        close.addEventListener('click', () => box.remove());
        box.append(text, close);
        banners.append(box);
      }
      box.querySelector('p').textContent = message;
    },
    showSearchResults(items, query) {
      searchResults.replaceChildren();
      if (!query || query.trim().length < 3) {
        searchResults.hidden = true;
        return;
      }
      searchResults.hidden = false;
      if (!items.length) {
        const item = document.createElement('li');
        item.textContent = 'Nenhum lugar encontrado.';
        searchResults.append(item);
        return;
      }
      for (const place of items) {
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'search-hit';
        button.textContent = place.label;
        button.addEventListener('click', () => emit('search-pick', place));
        item.append(button);
        searchResults.append(item);
      }
    },
  };
}

const MAX_LOG_ENTRIES = 200;

let logScrollPending = false;

// Reading scrollHeight forces a synchronous layout, so the scroll waits for the next frame.
function scheduleLogScroll(log) {
  if (logScrollPending) return;
  logScrollPending = true;
  requestAnimationFrame(() => {
    logScrollPending = false;
    log.scrollTop = log.scrollHeight;
  });
}

function pointsSpan(km) {
  if (!Number.isFinite(km) || km <= 0) return '—';
  return `${formatKm(km)} km`;
}
