import exec from 'k6/execution';
import http from 'k6/http';
import { check, sleep } from 'k6';
import { sessions, shopper } from './sessions.js';

const BASE = __ENV.BASE_URL || 'http://localhost:3002';
const trial = __ENV.TRIAL === '1';

export const options = {
  scenarios: {
    cart: {
      executor: 'ramping-vus', exec: 'addToCart', startVUs: 0,
      startTime: trial ? '2s' : '10s',
      stages: trial ? [{ duration: '6s', target: 12 }] : [{ duration: '60s', target: 60 }],
    },
    purchases: {
      executor: 'constant-vus', exec: 'buyDrop',
      vus: trial ? 8 : 40, duration: trial ? '8s' : '70s',
    },
  },
  thresholds: {
    'http_req_duration{phase:baseline}': ['p(95)<1000'],
    'http_req_duration{phase:mixed}': ['p(95)<1000'],
    checks: ['rate>0.99'],
  },
};

export function setup() {
  const accounts = sessions(BASE);
  if (http.get(BASE + '/drops/current').status !== 200) throw Error('Limited Drop requires v2');
  return accounts;
}

export function addToCart(accounts) {
  const productId = Math.random() < 0.5 ? 1 : 2;
  const res = http.post(BASE + '/cart/items', JSON.stringify({ productId }), shopper(accounts));
  check(res, { 'cart add ok': r => r.status === 201 });
  sleep(0.2);
}

export function buyDrop(accounts) {
  const dropId = Math.random() < 0.5 ? 1 : 2;
  const params = shopper(accounts);
  params.tags.phase = Date.now() - exec.scenario.startTime < (trial ? 2000 : 10000) ? 'baseline' : 'mixed';
  const res = http.post(BASE + '/drops/' + dropId + '/purchase', null, params);
  check(res, { 'drop purchase ok': r => r.status === 201 });
  sleep(0.2);
}
