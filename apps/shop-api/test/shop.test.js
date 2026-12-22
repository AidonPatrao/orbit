import assert from 'node:assert/strict';
import test from 'node:test';
import { requireAdmin, requireAuth, signToken } from '../src/auth.js';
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

test('v2 pricing applies promo once and rounds at the end (Finding 2)', () => {
  const result = calculateCartTotals(
    [
      { product_id: 1, price_cents: 1999, qty: 1 },
      { product_id: 2, price_cents: 333, qty: 1 },
    ],
    20
  );
  assert.equal(result.subtotalCents, 2332);
  assert.equal(result.discountCents, 466);
  assert.equal(result.totalCents, 1866);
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

  const reqUser = { cookies: { token: userToken } };
  let authed = false;
  requireAuth(reqUser, makeRes(), () => {
    authed = true;
  });
  assert.equal(authed, true);
  assert.equal(reqUser.user.email, 'user7@test.com');

  const forbiddenRes = makeRes();
  requireAdmin({ cookies: { token: userToken } }, forbiddenRes, () => {
    assert.fail('should not allow non-admin');
  });
  assert.equal(forbiddenRes.statusCode, 403);

  let adminPassed = false;
  requireAdmin({ cookies: { token: adminToken } }, makeRes(), () => {
    adminPassed = true;
  });
  assert.equal(adminPassed, true);
});

test('v2 app mounts drop endpoints and reports v2', async () => {
  const app = createApp();
  const server = app.listen(0);
  const { port } = server.address();
  try {
    const versionRes = await fetch(`http://127.0.0.1:${port}/version`);
    assert.equal(versionRes.status, 200);
    assert.deepEqual(await versionRes.json(), { version: 'v2' });

    const routes = app._router.stack
      .filter((layer) => layer.route)
      .map((layer) => `${Object.keys(layer.route.methods)[0].toUpperCase()} ${layer.route.path}`);
    assert.ok(routes.includes('GET /drops/current'));
    assert.ok(routes.includes('POST /drops/:id/purchase'));

    const metricsRes = await fetch(`http://127.0.0.1:${port}/metrics`);
    assert.equal(metricsRes.status, 200);
    const metrics = await metricsRes.json();
    assert.equal(metrics.version, 'v2');
  } finally {
    server.close();
  }
});
