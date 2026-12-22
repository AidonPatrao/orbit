import http from 'k6/http';
import exec from 'k6/execution';
import { sleep } from 'k6';
import { sessions, shopper } from './sessions.js';

const base = 'http://127.0.0.1:' + __ENV.SHOP_PORT;
const scenario = __ENV.JOURNEY;
const seconds = Number(__ENV.SECONDS_TOTAL);
const target = Number(__ENV.TARGET_VUS);
const ramp = Math.ceil(seconds * 0.7);
export const options = {
  scenarios: {
    shop: {
      executor: 'ramping-vus', startVUs: 1, gracefulStop: '12s',
      stages: [
        { duration: ramp + 's', target },
        { duration: (seconds - ramp) + 's', target },
      ],
    },
  },
  noCookiesReset: true,
  maxRedirects: 0,
  discardResponseBodies: true,
};

export function setup() {
  if (scenario === 'orders' || scenario === 'drop') return sessions(base);
}

let signedIn = false;
export default function (accounts) {
  const params = accounts ? shopper(accounts) : { headers: { 'Content-Type': 'application/json' } };
  function request(path, data) {
    const method = data ? 'POST' : 'GET';
    const tags = {
      name: method + ' ' + path.split('?')[0],
      load: String(exec.instance.vusActive),
    };
    const response = http.request(method, base + path, data ? JSON.stringify(data) : null,
      { ...params, tags, timeout: '10s' });
    return response.status >= 200 && response.status < 300;
  }

  if (scenario === 'local') {
    request(__ENV.LOCAL_PATH);
    return sleep(1);
  }
  if (scenario === 'login' || (scenario === 'checkout' && !signedIn)) {
    signedIn = request('/auth/login', {
      email: 'user' + __VU + '@test.com', password: __ENV.TEST_USER_PASSWORD,
    });
    if (scenario === 'login' || !signedIn) return sleep(0.8);
  }
  if (scenario === 'drop') {
    if ((__VU + __ITER) % 5 < 3) request('/cart/items', { productId: 1 });
    else request('/drops/1/purchase', {});
  } else {
    request('/products');
    sleep(0.3);
    request('/search?q=Merch');
    if (scenario === 'orders') request('/orders');
    if (scenario === 'checkout' && request('/cart/items', { productId: 1, size: 'M' })) {
      request('/cart');
      request('/checkout', {});
    }
  }
  sleep(0.8);
}
