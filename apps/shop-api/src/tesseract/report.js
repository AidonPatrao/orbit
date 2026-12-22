import { z } from 'zod';

const localUrl = z.string().trim().max(512)
  .regex(/^http:\/\/(localhost|127\.0\.0\.1):[1-9]\d{0,4}(?:\/[a-zA-Z0-9._~/-]*)?$/,
    'Enter an HTTP localhost URL with a port and optional path, without credentials or query parameters.')
  .refine(value => {
    const port = Number(value.split(':')[2]?.split('/')[0]);
    return port >= 1024 && port <= 65535 && port !== 3010;
  }, 'Choose an application port from 1024 to 65535, excluding dashboard port 3010.');

export const settings = z.object({
  version: z.enum(['v1', 'v2', 'both']),
  scenario: z.enum(['browse', 'orders', 'login', 'checkout', 'drop', 'local']),
  targets: z.object({ v1: localUrl.optional(), v2: localUrl.optional() }).strict().optional(),
  users: z.number().int().min(1).max(1000),
  duration: z.number().int().min(5).max(300),
  p95: z.number().min(10).max(30000).default(1000),
  errors: z.number().min(0).max(99).default(5),
}).strict().refine(s => s.scenario !== 'drop' || s.version === 'v2',
  'Limited Drop requires V2')
  .refine(s => {
    if (s.scenario !== 'local') return !s.targets;
    const versions = s.version === 'both' ? ['v1', 'v2'] : [s.version];
    return s.targets && Object.keys(s.targets).length === versions.length &&
      versions.every(v => s.targets[v]);
  }, 'Provide a localhost endpoint for each selected version.')
  .refine(s => s.scenario !== 'local' || (s.users <= 50 && s.duration <= 30),
    'Local URL tests allow up to 50 users and 30 seconds.');

function bucket() {
  return { times: [], failed: 0 };
}

function summarize({ times, failed }) {
  const count = times.length;
  if (!count) return null;
  times.sort((a, b) => a - b);
  return {
    count, failed, errorRate: 100 * failed / count,
    avg: times.reduce((sum, t) => sum + t, 0) / count,
    min: times[0], max: times[count - 1],
    p90: times[Math.ceil(count * 0.9) - 1], p95: times[Math.ceil(count * 0.95) - 1],
  };
}

export function collector(config) {
  const all = bucket();
  const routes = new Map();
  const loads = new Map();
  const timeline = [];
  const system = [];
  let first = Infinity, last = 0;
  function add(map, key) {
    if (!map.has(key)) map.set(key, bucket());
    return map.get(key);
  }
  const live = { requests: 0, failed: 0 };
  let sum = 0;
  function record({ tags, value, time }) {
    if (!tags.load) return; // Exclude setup logins.
    const end = Date.parse(time);
    if (!live.firstFailure && !(Number(tags.status) >= 200 && Number(tags.status) < 300)) {
      live.firstFailure = { route: tags.name, status: Number(tags.status), users: Number(tags.load), time };
    }
    live.requests++;
    sum += value;
    live.avg = sum / live.requests;
    live.latest = value;
    live.vus = Number(tags.load);
    first = Math.min(first, end - value);
    last = Math.max(last, end);
    for (const group of [all, add(routes, tags.name), add(loads, Number(tags.load))]) {
      group.times.push(value);
      if (!(Number(tags.status) >= 200 && Number(tags.status) < 300)) group.failed++;
    }
    live.failed = all.failed;
  }
  function finish(seconds) {
    const totals = summarize(all);
    if (!totals) throw Error('No measured HTTP requests. Check the test duration and k6 output.');
    const endpoints = Array.from(routes, ([route, b]) => ({ route, ...summarize(b) }));
    const curve = Array.from(loads, ([users, b]) => ({ users, ...summarize(b) }))
      .sort((a, b) => a.users - b.users);
    const breach = curve.findIndex(b => b.p95 > config.p95 || b.errorRate > config.errors);
    const limit = breach < 0 ? curve.at(-1) : curve[breach - 1];
    const summary = {
      ...totals, rps: totals.count / Math.max(seconds, (last - first) / 1000),
      sustained: limit?.users ?? 0, breach: curve[breach]?.users ?? null,
      peak: curve.at(-1).users,
    };
    for (const key of ['cpu', 'memory', 'pool', 'waiting', 'lag']) {
      summary[key] = system.length ? Math.max(...system.map(s => s[key])) : null;
    }
    return { summary, curve, endpoints, system, timeline, firstFailure: live.firstFailure };
  }
  return { record, finish, system, timeline, live };
}

export function diagnose(result) {
  const { summary: s, endpoints } = result;
  const slow = endpoints.reduce((a, b) => a.p95 >= b.p95 ? a : b);
  const worst = endpoints.reduce((a, b) => a.errorRate >= b.errorRate ? a : b);
  const notes = [];
  if (s.waiting > 0) notes.push('Pool queueing observed. Profile slow queries and transaction duration before increasing the pool.');
  if (slow.route === 'POST /auth/login' || (s.lag > 100 && endpoints.some(e => e.route === 'POST /auth/login'))) {
    notes.push('Password work or main-thread contention may delay requests. Compare async bcrypt and profile event-loop stalls.');
  }
  if (endpoints.some(e => e.route.includes('/cart/items'))) {
    notes.push('Cart writes can hold product locks. Inspect lock waits and shorten the stock transaction.');
  }
  if (slow.route === 'GET /orders') notes.push('Inspect the orders query plan and verify the user_id index.');
  if (!notes.length) notes.push('No unique cause is evident. Trace the slowest route and compare query time with server CPU under a longer ramp.');
  if (s.failed) notes.push('Inspect failed responses and timeouts before increasing traffic.');
  return { slow: slow.route, worst: worst.failed ? worst.route : null, notes };
}

export function verdict(results) {
  const a = results.v1?.summary, b = results.v2?.summary;
  if (!a || !b) return null;
  for (const [key, direction, label] of [['errorRate', -1, 'lower error rate'], ['p95', -1, 'lower p95'], ['rps', 1, 'higher throughput']]) {
    if (a[key] !== b[key]) return ((a[key] - b[key]) * direction > 0 ? 'V1' : 'V2') + ' leads on ' + label;
  }
  return 'Both versions tied on errors, p95 and throughput';
}
