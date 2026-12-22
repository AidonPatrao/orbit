import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BASE_URL || 'http://localhost:3001';
const PASSWORD = __ENV.TEST_USER_PASSWORD || 'test1234';
const TRIAL = __ENV.TRIAL === '1';

export const options = TRIAL
  ? { vus: 20, duration: '30s' }
  : {
      stages: [
        { duration: '20s', target: 5 },
        { duration: '40s', target: 25 },
        { duration: '20s', target: 0 },
      ],
      thresholds: {
        http_req_failed: ['rate<0.05'],
      },
    };

export default function () {
  const userNum = ((__VU - 1) % 2000) + 1;
  const res = http.post(
    `${BASE}/auth/login`,
    JSON.stringify({ email: `user${userNum}@test.com`, password: PASSWORD }),
    { headers: { 'Content-Type': 'application/json' } }
  );
  check(res, { 'login 200': (r) => r.status === 200 });
  sleep(0.5);
}
