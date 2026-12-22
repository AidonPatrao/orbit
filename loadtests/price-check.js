import http from 'k6/http';
import { check, sleep } from 'k6';
import { sessions, shopper } from './sessions.js';

const BASE = __ENV.BASE_URL || 'http://localhost:3001';

export const options = {
  ...(__ENV.TRIAL === '1'
    ? { vus: 20, iterations: 20 }
    : { vus: Number(__ENV.VUS || 10), duration: __ENV.DURATION || '30s' }),
  thresholds: { checks: ['rate==1'] },
};

export function setup() {
  return sessions(BASE);
}

export default function (accounts) {
  const params = shopper(accounts);
  const add = http.post(BASE + '/cart/items', JSON.stringify({ productId: 1 }), params);
  const promo = http.post(BASE + '/cart/promo', JSON.stringify({ code: 'FEST20' }), params);
  const cart = http.get(BASE + '/cart', params);
  check(cart, {
    'cart updated': r => add.status === 201 && promo.status === 200 && r.status === 200,
    'expected promo total': r => {
      if (r.status !== 200) return false;
      const body = r.json();
      const subtotal = body.items.reduce((sum, item) => sum + item.price_cents * item.qty, 0);
      return subtotal > 0 && body.promoCode === 'FEST20' &&
        body.totalCents === subtotal - Math.round(subtotal * 0.2);
    },
  });
  sleep(0.5);
}
