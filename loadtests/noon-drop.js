import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BASE_URL || 'http://localhost:3002';
const PASSWORD = __ENV.TEST_USER_PASSWORD || 'test1234';
const TRIAL = __ENV.TRIAL === '1';

export const options = TRIAL
  ? {
      scenarios: {
        trial: { executor: 'constant-vus', vus: 20, duration: '20s' },
      },
    }
  : {
      scenarios: {
        add_to_cart: {
          executor: 'ramping-vus',
          startVUs: 10,
          stages: [
            { duration: '20s', target: 30 },
            { duration: '40s', target: 60 },
            { duration: '15s', target: 0 },
          ],
          exec: 'addToCart',
        },
        drop_purchase: {
          executor: 'ramping-vus',
          startVUs: 5,
          stages: [
            { duration: '20s', target: 20 },
            { duration: '40s', target: 40 },
            { duration: '15s', target: 0 },
          ],
          exec: 'buyDrop',
        },
      },
    };

let loggedIn = false;

function ensureLogin() {
  if (loggedIn) return;
  const userNum = ((__VU - 1) % 2000) + 1;
  const res = http.post(
    `${BASE}/auth/login`,
    JSON.stringify({ email: `user${userNum}@test.com`, password: PASSWORD }),
    { headers: { 'Content-Type': 'application/json' } }
  );
  const ok = check(res, { 'login 200': (r) => r.status === 200 });
  if (ok) loggedIn = true;
}

export function addToCart() {
  ensureLogin();
  const productId = Math.random() < 0.5 ? 1 : 2;
  const res = http.post(
    `${BASE}/cart/items`,
    JSON.stringify({ productId, qty: 1, size: 'M' }),
    { headers: { 'Content-Type': 'application/json' } }
  );
  if (res.status === 401) loggedIn = false;
  check(res, { 'cart add ok': (r) => r.status === 201 });
  sleep(0.2);
}

export function buyDrop() {
  ensureLogin();
  const dropId = Math.random() < 0.5 ? 1 : 2;
  const res = http.post(`${BASE}/drops/${dropId}/purchase`, null);
  if (res.status === 401) loggedIn = false;
  check(res, { 'drop purchase ok': (r) => r.status === 201 || r.status === 409 });
  sleep(0.2);
}

export default function () {
  if (Math.random() < 0.6) {
    addToCart();
  } else {
    buyDrop();
  }
}
