import { monitorEventLoopDelay } from 'node:perf_hooks';
import { config } from './config.js';
import { getPoolStats } from './db.js';

const MAX_SAMPLES_PER_ROUTE = 200;
const routeSamples = new Map();

const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();

let lastCpu = process.cpuUsage();
let lastTime = process.hrtime.bigint();
let cachedCpuPercent = 0;
let cachedLagMs = 0;

function sampleRuntimeStats() {
  const now = process.hrtime.bigint();
  const elapsedMs = Number(now - lastTime) / 1e6;
  if (elapsedMs >= 500) {
    const cpuDelta = process.cpuUsage(lastCpu);
    const cpuMs = (cpuDelta.user + cpuDelta.system) / 1000;
    cachedCpuPercent = Number(Math.min(100, (cpuMs / elapsedMs) * 100).toFixed(1));
    // Use max lag over the sampling window so brief sync event-loop stalls aren't hidden by idle ticks.
    cachedLagMs = Number((loopDelay.max / 1e6).toFixed(1));
    loopDelay.reset();
    lastCpu = process.cpuUsage();
    lastTime = now;
  }
}

export function recordRequest(route, durationMs, statusCode) {
  let list = routeSamples.get(route);
  if (!list) {
    list = [];
    routeSamples.set(route, list);
  }
  list.push({ durationMs, isError: statusCode >= 500 });
  if (list.length > MAX_SAMPLES_PER_ROUTE) {
    list.shift();
  }
}

export function metricsMiddleware(req, res, next) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const routePath = req.route?.path;
    if (!routePath || routePath === '/metrics' || routePath === '/health') return;
    const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
    const route = `${req.method} ${req.baseUrl}${routePath}`;
    recordRequest(route, durationMs, res.statusCode);
  });
  next();
}

export function getMetricsSnapshot() {
  sampleRuntimeStats();
  const endpoints = [];
  for (const [route, samples] of routeSamples.entries()) {
    const sorted = samples.map((s) => s.durationMs).sort((a, b) => a - b);
    const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
    const errors = samples.filter((s) => s.isError).length;
    endpoints.push({
      route,
      p95Ms: Math.round(sorted[p95Idx] || 0),
      errorRate: Number((errors / samples.length).toFixed(3)),
    });
  }
  return {
    version: config.version,
    cpuPercent: cachedCpuPercent,
    memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    eventLoopLagMs: cachedLagMs,
    pool: getPoolStats(),
    endpoints,
  };
}

export function isLocalAddress(addr = '') {
  const ip = addr.replace(/^::ffff:/, '');
  return (
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  );
}
