import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BASE_URL || 'http://localhost:3001';
const PASSWORD = __ENV.TEST_USER_PASSWORD || 'test1234';
const TRIAL = __ENV.TRIAL === '1';

// Product 1 is 1999 cents; with FEST20 (20% off), expected total is 1599 cents.
const HOT_PRODUCT_ID = 1;
const PROMO = 'FEST20';
const EXPECTED_TOTAL_CENTS = 1599;

export const options = TRIAL
  ? { vus: 1, iterations: 1 }
  : {
      vus: Number(__ENV.VUS || 10),
      duration: __ENV.DURATION || '30s',
    };

let loggedIn = false;

export default function () {
  const userNum = ((__VU - 1) % 2000) + 1;
  const headers = { 'Content-Type': 'application/json' };

  if (!loggedIn) {
    const login = http.post(
      `${BASE}/auth/login`,
      JSON.stringify({ email: `user${userNum}@test.com`, password: PASSWORD }),
      { headers }
    );
    if (check(login, { 'login 200': (r) => r.status === 200 })) {
      loggedIn = true;
    }
  }

  http.post(
    `${BASE}/cart/items`,
    JSON.stringify({ productId: HOT_PRODUCT_ID, qty: 1, size: 'M' }),
    { headers }
  );
  http.post(`${BASE}/cart/promo`, JSON.stringify({ code: PROMO }), { headers });

  const cart = http.get(`${BASE}/cart`);
  if (cart.status === 401) loggedIn = false;
  check(cart, {
    'cart 200': (r) => r.status === 200,
    'expected promo total': (r) => {
      const body = r.json();
      // Only compare cleanly when qty is 1; scale by qty if user re-runs across iterations.
      const item = (body.items || []).find((i) => i.product_id === HOT_PRODUCT_ID);
      if (!item || item.qty === 1) return body.totalCents === EXPECTED_TOTAL_CENTS;
      const expected = Math.round(item.price_cents * item.qty * 0.8);
      return body.totalCents === expected;
    },
  });
  sleep(0.5);
}
