document.addEventListener('DOMContentLoaded', function() {
  const mapContainer = document.getElementById('map-container');
  const distanceInfo = document.getElementById('distance-info');

  let hoveredEdge = null;
  let hoverListenersAttached = false;
  let edgeIndex = new Map();
  let indexedSvg = null;

  function edgePairKey(cityA, cityB) {
    return cityA < cityB ? `${cityA}|${cityB}` : `${cityB}|${cityA}`;
  }

  // Rebuilt only when the SVG is replaced, so lookups stay O(1) during animation.
  function getEdgeIndex() {
    const svg = mapContainer.querySelector('svg');
    if (svg !== indexedSvg) {
      indexedSvg = svg;
      edgeIndex = new Map();
      if (svg) {
        svg.querySelectorAll('.edge').forEach(edge => {
          edgeIndex.set(
            edgePairKey(edge.getAttribute('data-from'), edge.getAttribute('data-to')),
            edge
          );
        });
      }
    }
    return edgeIndex;
  }

  function clearHover() {
    mapContainer.classList.remove('is-hovering-edge');
    if (hoveredEdge) {
      hoveredEdge.querySelector('.road').classList.remove('is-hovered');
      hoveredEdge = null;
    }
    distanceInfo.textContent = '';
  }

  function setHover(edge) {
    hoveredEdge = edge;
    mapContainer.classList.add('is-hovering-edge');
    edge.querySelector('.road').classList.add('is-hovered');

    const from = edge.getAttribute('data-from');
    const to = edge.getAttribute('data-to');
    const dist = edge.getAttribute('data-distance');
    distanceInfo.textContent = `${from} → ${to} Distance: ${dist}`;
  }

  function handleMapMouseOver(event) {
    const edge = event.target.closest('.edge');
    if (edge === hoveredEdge) return;
    clearHover();
    if (edge) setHover(edge);
  }

  function handleMapMouseOut(event) {
    if (!hoveredEdge) return;
    const next = event.relatedTarget;
    if (next && hoveredEdge.contains(next)) return;
    clearHover();
  }

  // Hover is delegated to the map container, so it works for any SVG generated later
  // and does not attach per-edge listeners.
  function setupEdgeHoverEffects() {
    clearHover();
    if (!hoverListenersAttached) {
      mapContainer.addEventListener('mouseover', handleMapMouseOver);
      mapContainer.addEventListener('mouseout', handleMapMouseOut);
      hoverListenersAttached = true;
    }
  }

  // Create ant SVG element
  function createAnt(id) {
    const svg = document.querySelector('svg');
    const ant = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    ant.setAttribute('id', `ant-${id}`);
    ant.setAttribute('r', '3');
    ant.setAttribute('fill', '#ffcc00');
    ant.setAttribute('stroke', '#333');
    ant.setAttribute('stroke-width', '0.5');
    svg.appendChild(ant);
    return ant;
  }

  // Remove an ant from the SVG
  function removeAnt(id) {
    const ant = document.getElementById(`ant-${id}`);
    if (ant) {
      ant.remove();
    }
  }

  // Get city position
  function getCityPosition(cityId) {
    const city = document.getElementById(cityId);
    return {
      x: parseFloat(city.getAttribute('cx')),
      y: parseFloat(city.getAttribute('cy'))
    };
  }

  // Move ant along path
  async function moveAnt(antElement, startPos, endPos, duration = 500) {
    return new Promise(resolve => {
      const startTime = performance.now();

      function animate(time) {
        const elapsed = time - startTime;
        const progress = Math.min(elapsed / duration, 1);

        const x = startPos.x + (endPos.x - startPos.x) * progress;
        const y = startPos.y + (endPos.y - startPos.y) * progress;

        antElement.setAttribute('cx', x);
        antElement.setAttribute('cy', y);

        if (progress < 1) {
          requestAnimationFrame(animate);
        } else {
          resolve();
        }
      }

      requestAnimationFrame(animate);
    });
  }

  // Find edge element between two cities
  function findEdgeElement(cityA, cityB) {
    return getEdgeIndex().get(edgePairKey(cityA, cityB)) || null;
  }

  // Update edge style based on pheromone level
  function updateEdgeStyle(edge, pheromoneLevel) {
    const roadElement = edge.querySelector('.road');
    const normalizedLevel = Math.min(pheromoneLevel / 5, 1); // Adjust max level as needed

    const h = 120 - normalizedLevel * 120; // Hue: 120 (green) to 0 (red)
    const s = 80; // Saturation
    const l = 40 + normalizedLevel * 20; // Lightness

    roadElement.style.stroke = `hsl(${h}, ${s}%, ${l}%)`;
    roadElement.style.strokeWidth = `${1 + normalizedLevel * 4}px`;
  }

  // Reset all edges to default style
  function resetEdges() {
    document.querySelectorAll('.road').forEach(road => {
      road.style.stroke = '';
      road.style.strokeWidth = '';
      road.classList.remove('road-hovered', 'road-dimmed', 'highlighted');
    });
  }

  // Expose UI functions to the global scope for use by main.js
  window.UI = {
    createAnt,
    removeAnt,
    getCityPosition,
    moveAnt,
    findEdgeElement,
    updateEdgeStyle,
    resetEdges,
    setupEdgeHoverEffects
  };

  setupEdgeHoverEffects();
});
