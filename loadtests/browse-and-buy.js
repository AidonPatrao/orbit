import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BASE_URL || 'http://localhost:3001';
const PASSWORD = __ENV.TEST_USER_PASSWORD || 'test1234';
const TRIAL = __ENV.TRIAL === '1';

export const options = TRIAL
  ? { vus: 20, duration: '30s' }
  : {
      scenarios: {
        breakpoint: {
          executor: 'ramping-arrival-rate',
          startRate: 10,
          timeUnit: '1s',
          preAllocatedVUs: 200,
          maxVUs: 1000,
          stages: [{ duration: '5m', target: 1000 }],
        },
      },
      thresholds: {
        http_req_failed: [{ threshold: 'rate<0.05', abortOnFail: true }],
        http_req_duration: [{ threshold: 'p(95)<1000', abortOnFail: true }],
      },
    };

let loggedIn = false;

export default function () {
  if (!loggedIn) {
    const userNum = ((__VU - 1) % 2000) + 1;
    const headers = { 'Content-Type': 'application/json' };
    const login = http.post(
      `${BASE}/auth/login`,
      JSON.stringify({ email: `user${userNum}@test.com`, password: PASSWORD }),
      { headers }
    );
    if (check(login, { 'login 200': (r) => r.status === 200 })) {
      loggedIn = true;
    }
  }

  http.get(`${BASE}/products`);
  http.get(
    Math.random() < 0.7 ? `${BASE}/search?q=Merch` : `${BASE}/products/trending`
  );
  const orders = http.get(`${BASE}/orders`);
  if (orders.status === 401) loggedIn = false;
  check(orders, { 'orders 200': (r) => r.status === 200 });
  sleep(1);
}
