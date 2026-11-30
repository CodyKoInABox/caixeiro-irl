/**
 * Otimização por colônia de formigas para o caixeiro viajante.
 * A roleta, a evaporação, o depósito, o reforço da melhor rota e a
 * velocidade máxima seguem a simulação original. Só a identificação
 * das arestas mudou: chave ordenada e distâncias em quilômetros.
 */
import { edgeKey } from './geo.js';

export class ACO {
  constructor(cities, distances, options = {}) {
    this.cities = cities;
    this.distances = distances;
    this.numCities = cities.length;

    this.alpha = options.alpha ?? 1;
    this.beta = options.beta ?? 2;
    this.rho = options.rho ?? 0.5;
    this.Q = options.Q ?? 100;
    this.numAnts = options.numAnts || Math.max(1, Math.floor(this.numCities / 2));
    this.maxIterations = options.maxIterations || 10;
    this.iterationDelay = options.iterationDelay ?? 500;
    this.bestPathReinforcement = options.bestPathReinforcement || false;
    this.isFullSpeed = options.isFullSpeed || false;
    this.random = options.random || Math.random;
    this.edgeKeyCache = new Map();

    this.pheromones = {};
    for (let i = 0; i < this.numCities; i += 1) {
      for (let j = 0; j < this.numCities; j += 1) {
        if (i !== j) {
          const key = this.getEdgeKey(this.cities[i], this.cities[j]);
          this.pheromones[key] = 0.1;
        }
      }
    }

    this.bestRoute = null;
    this.bestDistance = Infinity;
    this.currentIteration = 0;
    this.ants = [];
    this.cancelled = false;
    this._clearSleep = null;

    this.onAntMove = options.onAntMove || (() => {});
    this.onPheromoneUpdate = options.onPheromoneUpdate || (() => {});
    this.onIterationComplete = options.onIterationComplete || (() => {});
    this.onProgress = options.onProgress || (() => {});
  }

  reportProgress(stage, fraction) {
    this.onProgress({
      stage,
      iteration: this.currentIteration + 1,
      maxIterations: this.maxIterations,
      fraction,
    });
  }

  getEdgeKey(cityA, cityB) {
    let row = this.edgeKeyCache.get(cityA);
    if (!row) {
      row = new Map();
      this.edgeKeyCache.set(cityA, row);
    }
    let key = row.get(cityB);
    if (key === undefined) {
      key = edgeKey(cityA, cityB);
      row.set(cityB, key);
    }
    return key;
  }

  cancel() {
    this.cancelled = true;
    if (this._clearSleep) this._clearSleep();
  }

  sleep(ms) {
    if (this.cancelled || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this._clearSleep = null;
        resolve();
      }, ms);
      this._clearSleep = () => {
        clearTimeout(timer);
        this._clearSleep = null;
        resolve();
      };
    });
  }

  async start() {
    this.cancelled = false;
    this.currentIteration = 0;
    this.bestRoute = null;
    this.bestDistance = Infinity;

    while (this.currentIteration < this.maxIterations) {
      if (this.cancelled) break;
      await this.runIteration();
      if (this.cancelled) break;

      this.currentIteration += 1;
      this.onIterationComplete(this.currentIteration, this.bestRoute, this.bestDistance);

      if (!this.isFullSpeed) {
        await this.sleep(this.iterationDelay);
      }
    }

    return {
      route: this.bestRoute,
      distance: this.bestDistance,
      cancelled: this.cancelled,
    };
  }

  async runIteration() {
    this.ants = [];
    for (let i = 0; i < this.numAnts; i += 1) {
      const startCity = this.cities[Math.floor(this.random() * this.numCities)];
      this.ants.push({
        id: i,
        currentCity: startCity,
        visitedCities: [startCity],
        visited: new Set([startCity]),
        totalDistance: 0,
      });
    }

    this.reportProgress('ants', 0);
    for (let stepCount = 1; stepCount < this.numCities; stepCount += 1) {
      if (this.cancelled) return;
      for (const ant of this.ants) {
        if (this.cancelled) return;
        const nextCity = await this.chooseNextCity(ant);
        if (nextCity) {
          const distance = this.distances[this.getEdgeKey(ant.currentCity, nextCity)];
          ant.totalDistance += distance;

          if (!this.isFullSpeed) {
            await this.onAntMove(ant.id, ant.currentCity, nextCity, distance);
          }

          ant.currentCity = nextCity;
          ant.visitedCities.push(nextCity);
          ant.visited.add(nextCity);
        }
      }
      this.reportProgress('ants', stepCount / this.numCities);
    }

    if (this.cancelled) return;

    for (const ant of this.ants) {
      if (this.cancelled) return;
      const startCity = ant.visitedCities[0];
      const distance = this.distances[this.getEdgeKey(ant.currentCity, startCity)];
      ant.totalDistance += distance;

      if (!this.isFullSpeed) {
        await this.onAntMove(ant.id, ant.currentCity, startCity, distance);
      }

      ant.visitedCities.push(startCity);
    }

    if (this.cancelled) return;
    this.reportProgress('pheromones', 0);
    await this.updatePheromones();
    if (this.cancelled) return;

    for (const ant of this.ants) {
      if (ant.totalDistance < this.bestDistance) {
        this.bestDistance = ant.totalDistance;
        this.bestRoute = [...ant.visitedCities];
      }
    }
  }

  async chooseNextCity(ant) {
    const unvisitedCities = this.cities.filter((city) => !ant.visited.has(city));
    if (unvisitedCities.length === 0) return null;

    const probabilities = [];
    let totalProbability = 0;

    for (const city of unvisitedCities) {
      const edge = this.getEdgeKey(ant.currentCity, city);
      const pheromone = this.pheromones[edge] ** this.alpha;
      const distance = this.distances[edge];
      const visibility = (1 / distance) ** this.beta;
      const probability = pheromone * visibility;
      probabilities.push({ city, probability });
      totalProbability += probability;
    }

    for (const item of probabilities) {
      item.probability /= totalProbability;
    }

    const random = this.random();
    let cumulativeProbability = 0;
    for (const item of probabilities) {
      cumulativeProbability += item.probability;
      if (random <= cumulativeProbability) return item.city;
    }

    return unvisitedCities[0];
  }

  async updatePheromones() {
    for (const edge in this.pheromones) {
      this.pheromones[edge] *= (1 - this.rho);
    }

    let bestAnt = null;
    let bestAntDistance = Infinity;
    for (const ant of this.ants) {
      if (ant.totalDistance < bestAntDistance) {
        bestAntDistance = ant.totalDistance;
        bestAnt = ant;
      }
    }

    for (const ant of this.ants) {
      if (this.cancelled) return;
      const contribution = this.Q / ant.totalDistance;
      for (let i = 0; i < ant.visitedCities.length - 1; i += 1) {
        if (this.cancelled) return;
        const cityA = ant.visitedCities[i];
        const cityB = ant.visitedCities[i + 1];
        const edge = this.getEdgeKey(cityA, cityB);
        this.pheromones[edge] += contribution;
        if (this.bestPathReinforcement && ant === bestAnt) {
          this.pheromones[edge] += contribution * 2;
        }
        if (!this.isFullSpeed) {
          await this.onPheromoneUpdate(edge, this.pheromones[edge]);
        }
      }
    }

    if (this.cancelled) return;

    if (this.bestPathReinforcement && this.bestRoute) {
      const bestPathContribution = (this.Q / this.bestDistance) * 1.5;
      for (let i = 0; i < this.bestRoute.length - 1; i += 1) {
        if (this.cancelled) return;
        const cityA = this.bestRoute[i];
        const cityB = this.bestRoute[i + 1];
        const edge = this.getEdgeKey(cityA, cityB);
        this.pheromones[edge] += bestPathContribution;
        if (!this.isFullSpeed) {
          await this.onPheromoneUpdate(edge, this.pheromones[edge]);
        }
      }
    }

    if (this.isFullSpeed) {
      for (const edge in this.pheromones) {
        this.onPheromoneUpdate(edge, this.pheromones[edge]);
      }
    }
  }

  setAlpha(alpha) { this.alpha = alpha; }
  setBeta(beta) { this.beta = beta; }
  setIterationDelay(delay) { this.iterationDelay = delay; }
  setMaxIterations(maxIterations) { this.maxIterations = maxIterations; }
  setNumAnts(numAnts) { this.numAnts = numAnts; }
  setEvaporationRate(rate) { this.rho = rate; }
  setPheromoneConstant(constant) { this.Q = constant; }
  setBestPathReinforcement(enabled) { this.bestPathReinforcement = enabled; }
  setFullSpeed(enabled) { this.isFullSpeed = enabled; }
}
