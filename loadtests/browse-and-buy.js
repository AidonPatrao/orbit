import http from 'k6/http';
import { check, sleep } from 'k6';
import { sessions, shopper } from './sessions.js';

const BASE = __ENV.BASE_URL || 'http://localhost:3001';
const trial = __ENV.TRIAL === '1';

export const options = {
  ...(trial ? { vus: 20, iterations: 20 } : {
    stages: [{ duration: '5m', target: 1000 }],
  }),
  thresholds: {
    'http_req_failed{phase:shopping}': [{ threshold: 'rate<0.05', abortOnFail: true }],
    'http_req_duration{phase:shopping}': [{ threshold: 'p(95)<1000', abortOnFail: true }],
    'http_req_duration{name:orders}': ['p(95)<1000'],
  },
};

export function setup() {
  return sessions(BASE, 100);
}

export default function (accounts) {
  const params = shopper(accounts);
  http.get(BASE + '/products', params);
  http.get(BASE + (Math.random() < 0.7 ? '/search?q=Merch' : '/products/trending'), params);
  const orders = http.get(BASE + '/orders', { ...params, tags: { ...params.tags, name: 'orders' } });
  check(orders, { 'orders 200': r => r.status === 200 });
  sleep(1);
}
