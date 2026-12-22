import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend } from 'k6/metrics';

const BASE = __ENV.BASE_URL || 'http://localhost:3001';
const PASSWORD = __ENV.TEST_USER_PASSWORD || 'test1234';
const burst = __ENV.TRIAL === '1' ? 20 : Number(__ENV.BURST || 0);
const loginMs = new Trend('login_latency', true);
const probeMs = new Trend('catalog_during_login', true);

export const options = {
  scenarios: {
    logins: burst
      ? { executor: 'per-vu-iterations', vus: burst, iterations: 1 }
      : {
          executor: 'ramping-vus',
          stages: [
            { duration: '20s', target: 5 },
            { duration: '40s', target: 25 },
            { duration: '20s', target: 0 },
          ],
        },
    probe: {
      executor: 'constant-vus', exec: 'probe', vus: 1,
      startTime: '250ms', duration: burst ? '1s' : '80s',
    },
  },
  thresholds: { http_req_failed: ['rate<0.05'] },
};

export function probe() {
  const res = http.get(BASE + '/products/trending');
  probeMs.add(res.timings.duration);
  check(res, { 'catalog 200': r => r.status === 200 });
  sleep(0.2);
}

export default function () {
  const userNum = ((__VU - 1) % 2000) + 1;
  const res = http.post(
    BASE + '/auth/login',
    JSON.stringify({ email: 'user' + userNum + '@test.com', password: PASSWORD }),
    { headers: { 'Content-Type': 'application/json' } }
  );
  loginMs.add(res.timings.duration);
  check(res, { 'login 200': r => r.status === 200 });
  sleep(0.5);
}
