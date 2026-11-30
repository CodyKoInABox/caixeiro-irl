/**
 * Desenho progressivo da malha. A rede de ruas chega em lotes e cada rota
 * calculada ganha um traço que cresce. Um único quadro por vez entrega os
 * dados ao mapa. Com movimento reduzido, tudo aparece de uma vez.
 */

const NETWORK_FRAMES = 48;
const ROUTE_MS = 240;
const MIN_ROUTE_MS = 40;
const MAX_ROUTES = 1500;
const START_SLOTS = 24;
const EMPTY = { type: 'FeatureCollection', features: [] };

export function createStreetBuild({
  render,
  reducedMotion = () => false,
  schedule = (fn) => requestAnimationFrame(fn),
  cancelSchedule = (id) => cancelAnimationFrame(id),
  now = () => performance.now(),
} = {}) {
  let pendingNetwork = [];
  let networkChunk = 0;
  let drawnNetwork = [];
  let routeQueue = [];
  let queueHead = 0;
  let active = [];
  let drawnRoutes = [];
  let frameId = 0;
  let waiters = [];

  function backlog() {
    return routeQueue.length - queueHead;
  }

  function idle() {
    return pendingNetwork.length === 0 && backlog() === 0 && active.length === 0;
  }

  function notifyIdle() {
    if (!idle() || !waiters.length) return;
    const ready = waiters;
    waiters = [];
    for (const resolve of ready) resolve();
  }

  function kick() {
    if (!frameId) frameId = schedule(tick);
  }

  function takeRoute() {
    const coords = routeQueue[queueHead];
    queueHead += 1;
    if (queueHead > 512 && queueHead * 2 > routeQueue.length) {
      routeQueue = routeQueue.slice(queueHead);
      queueHead = 0;
    }
    return coords;
  }

  function keepRoute(coords) {
    if (drawnRoutes.length < MAX_ROUTES) drawnRoutes.push(coords);
  }

  function drainNetwork(animate) {
    if (!pendingNetwork.length) return false;
    const take = animate ? Math.min(pendingNetwork.length, networkChunk) : pendingNetwork.length;
    for (let index = 0; index < take; index += 1) drawnNetwork.push(pendingNetwork[index]);
    pendingNetwork = pendingNetwork.slice(take);
    if (!pendingNetwork.length) networkChunk = 0;
    return true;
  }

  function startRoutes(moment) {
    const queued = backlog();
    if (!queued) return false;
    const starts = Math.max(1, Math.ceil(queued / START_SLOTS));
    const duration = Math.max(MIN_ROUTE_MS, Math.min(ROUTE_MS, (ROUTE_MS * 12) / Math.max(12, queued)));
    for (let index = 0; index < starts && backlog() > 0; index += 1) {
      active.push({ coords: takeRoute(), start: moment, duration });
    }
    return true;
  }

  function finishRoutes(moment) {
    const still = [];
    let changed = false;
    for (const item of active) {
      if (moment - item.start >= item.duration) {
        keepRoute(item.coords);
        changed = true;
      } else {
        still.push(item);
      }
    }
    active = still;
    return changed;
  }

  function routeCollection(moment) {
    const parts = drawnRoutes.slice();
    for (const item of active) {
      const ratio = easeOut(Math.min(1, (moment - item.start) / item.duration));
      const partial = partialPath(item.coords, ratio);
      if (partial) parts.push(partial);
    }
    return multi(parts);
  }

  function tick() {
    frameId = 0;
    const moment = now();
    const animate = !reducedMotion();
    let dirty = drainNetwork(animate);

    if (animate) {
      dirty = startRoutes(moment) || dirty;
    } else {
      while (backlog() > 0) {
        keepRoute(takeRoute());
        dirty = true;
      }
    }

    dirty = finishRoutes(moment) || dirty;
    dirty = dirty || active.length > 0;

    if (dirty) {
      render(multi(drawnNetwork), routeCollection(moment));
    }

    if (idle()) {
      notifyIdle();
    } else {
      kick();
    }
  }

  function stop() {
    if (frameId) cancelSchedule(frameId);
    frameId = 0;
    pendingNetwork = [];
    networkChunk = 0;
    routeQueue = [];
    queueHead = 0;
    active = [];
    notifyIdle();
  }

  return {
    addNetwork(lines) {
      if (!Array.isArray(lines) || !lines.length) return;
      for (const line of lines) {
        if (line?.length >= 2) pendingNetwork.push(line);
      }
      networkChunk = Math.max(networkChunk, Math.ceil(pendingNetwork.length / NETWORK_FRAMES));
      kick();
    },
    addRoute(coords) {
      if (!Array.isArray(coords) || coords.length < 2) return;
      routeQueue.push(coords);
      kick();
    },
    idle,
    settle(timeoutMs) {
      if (idle()) return Promise.resolve();
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
    stop,
    clear() {
      stop();
      drawnNetwork = [];
      drawnRoutes = [];
      render(EMPTY, EMPTY);
    },
  };
}

function multi(parts) {
  if (!parts.length) return EMPTY;
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: parts } }],
  };
}

function easeOut(t) {
  return 1 - (1 - t) ** 3;
}

function partialPath(coords, ratio) {
  if (ratio >= 1) return coords;
  const last = coords.length - 1;
  const position = ratio * last;
  const index = Math.floor(position);
  const frac = position - index;
  const head = coords.slice(0, index + 1);
  const [ax, ay] = coords[index];
  const [bx, by] = coords[index + 1];
  head.push([ax + (bx - ax) * frac, ay + (by - ay) * frac]);
  return head.length >= 2 ? head : null;
}
