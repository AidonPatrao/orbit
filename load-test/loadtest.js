import http from 'k6/http';
import { sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

export const options = {
  vus: Number(__ENV.USERS || 20), duration: '30s',
  noCookiesReset: true, discardResponseBodies: true, maxRedirects: 0,
};

const base = __ENV.BASE || 'http://localhost:3001';
const paths = ['/auth/login', '/products', '/search?q=tee', '/cart/items', '/checkout', '/orders'];
const latency = paths.map((_, i) => new Trend('latency_' + i, true));
const errors = paths.map((_, i) => new Rate('errors_' + i));
const journey = new Trend('journey_ms', true);
const failures = new Rate('failures');

function request(i, body) {
  const url = base + paths[i];
  const r = body ? http.post(url, JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
  }) : http.get(url);
  const failed = r.status < 200 || r.status >= 300;
  latency[i].add(r.timings.duration);
  errors[i].add(failed);
  failures.add(failed);
  if (i !== 0) journey.add(r.timings.duration);
  if (failed && __ITER === 0) console.error(paths[i], r.status, r.error || '');
  return !failed;
}

let loggedIn;
export default function () {
  if (__ITER === 0) loggedIn = request(0, { email: `user${__VU}@test.com`, password: 'test1234' });
  if (!loggedIn) return sleep(1);
  request(1);
  request(2);
  request(3, { productId: 1 });
  request(4, {});
  request(5);
  sleep(1);
}

export function handleSummary({ metrics }) {
  function stats(time, error) {
    const rate = metrics[error]?.values;
    if (!rate || !(rate.passes + rate.fails)) return { p95_ms: null, error_rate: null };
    return { p95_ms: metrics[time]?.values['p(95)'] ?? null, error_rate: rate.rate };
  }
  const endpoints = {};
  paths.forEach((path, i) => { endpoints[path] = stats('latency_' + i, 'errors_' + i); });
  return { stdout: JSON.stringify({ ...stats('journey_ms', 'failures'), endpoints }) };
}
