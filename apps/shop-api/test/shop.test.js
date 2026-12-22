import assert from 'node:assert/strict';
import test from 'node:test';
import { AUTH_COOKIE, requireAdmin, requireAuth, signToken } from '../src/auth.js';
import {
  getMetricsSnapshot,
  isLocalAddress,
  recordRequest,
} from '../src/metrics.js';
import { calculateCartTotals } from '../src/pricing.js';
import { createApp } from '../src/server.js';

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test('pricing fixed mode applies promo once and rounds at the end', () => {
  const result = calculateCartTotals(
    [
      { product_id: 1, price_cents: 1999, qty: 1 },
      { product_id: 2, price_cents: 333, qty: 1 },
    ],
    20,
    'fixed'
  );
  assert.equal(result.subtotalCents, 2332);
  assert.equal(result.discountCents, 466);
  assert.equal(result.totalCents, 1866);
});

test('pricing buggy mode double-discounts and rounds per line (Finding 2)', () => {
  const result = calculateCartTotals(
    [{ product_id: 1, price_cents: 1999, qty: 1 }],
    20,
    'buggy'
  );
  // 1999 * 0.8 = 1599.2 -> 1599; second 20% off -> round(319.8)=320 -> 1279
  assert.equal(result.subtotalCents, 1999);
  assert.equal(result.totalCents, 1279);
  assert.ok(result.totalCents < 1599);
});

test('metrics snapshot matches spec shape and local address check', () => {
  recordRequest('POST /cart/items', 120, 201);
  recordRequest('POST /cart/items', 500, 500);
  const snap = getMetricsSnapshot();

  assert.equal(typeof snap.version, 'string');
  assert.equal(typeof snap.cpuPercent, 'number');
  assert.equal(typeof snap.memoryMb, 'number');
  assert.equal(typeof snap.eventLoopLagMs, 'number');
  assert.deepEqual(Object.keys(snap.pool).sort(), ['idle', 'total', 'waiting']);

  const cartMetric = snap.endpoints.find((e) => e.route === 'POST /cart/items');
  assert.ok(cartMetric);
  assert.equal(cartMetric.errorRate, 0.5);

  assert.equal(isLocalAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLocalAddress('::1'), true);
  assert.equal(isLocalAddress('172.18.0.1'), true);
  assert.equal(isLocalAddress('8.8.8.8'), false);
});

test('auth middleware verifies JWT cookie and enforces admin role', () => {
  const userToken = signToken({ id: 7, email: 'user7@test.com', role: 'user' });
  const adminToken = signToken({ id: 1, email: 'admin@test.com', role: 'admin' });

  const noCookieRes = makeRes();
  requireAuth({ cookies: {} }, noCookieRes, () => {
    assert.fail('should not call next without cookie');
  });
  assert.equal(noCookieRes.statusCode, 401);

  const reqUser = { cookies: { [AUTH_COOKIE]: userToken } };
  let authed = false;
  requireAuth(reqUser, makeRes(), () => {
    authed = true;
  });
  assert.equal(authed, true);
  assert.equal(reqUser.user.email, 'user7@test.com');

  const forbiddenRes = makeRes();
  requireAdmin({ cookies: { [AUTH_COOKIE]: userToken } }, forbiddenRes, () => {
    assert.fail('should not allow non-admin');
  });
  assert.equal(forbiddenRes.statusCode, 403);

  let adminPassed = false;
  requireAdmin({ cookies: { [AUTH_COOKIE]: adminToken } }, makeRes(), () => {
    adminPassed = true;
  });
  assert.equal(adminPassed, true);
});

test('v1 app does not mount drop endpoints', async () => {
  const app = createApp();
  const server = app.listen(0);
  const { port } = server.address();
  try {
    const versionRes = await fetch(`http://127.0.0.1:${port}/version`);
    assert.equal(versionRes.status, 200);
    assert.deepEqual(await versionRes.json(), { version: 'v1' });

    const dropRes = await fetch(`http://127.0.0.1:${port}/drops/current`);
    assert.equal(dropRes.status, 404);

    const metricsRes = await fetch(`http://127.0.0.1:${port}/metrics`);
    assert.equal(metricsRes.status, 200);
    const metrics = await metricsRes.json();
    assert.equal(metrics.version, 'v1');
  } finally {
    server.close();
  }
});
