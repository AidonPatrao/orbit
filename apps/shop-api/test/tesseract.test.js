import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settings, collector, diagnose, verdict } from '../src/tesseract/report.js';

const input = { version: 'both', scenario: 'browse', duration: 10, users: 20 };

test('only bounded, fixed workloads can be submitted', () => {
  assert.equal(settings.parse(input).p95, 1000);
  for (const changes of [
    { users: 1001 }, { users: 0 }, { duration: 301 }, { duration: -2 },
    { users: 0.5 }, { scenario: 'drop' }, { version: 'unknown' },
    { url: 'https://example.invalid' }, { errors: 100 }, { p95: 0 },
  ]) assert.equal(settings.safeParse({ ...input, ...changes }).success, false);
});

test('aggregate k6 requests by observed load, excluding setup and tracking the first failure', () => {
  const c = collector(settings.parse(input));
  const point = (load, value, status = 200) => c.record({
    tags: { load, status, name: 'GET /products' }, value, time: '2026-01-01T00:00:00Z',
  });
  point(undefined, 5000);
  point(1, 10);
  point(2, 20);
  point(3, 1100);
  point(4, 40, 503);
  const result = c.finish(10);
  assert.equal(result.summary.sustained, 2);
  assert.equal(result.summary.breach, 3);
  assert.equal(result.summary.p95, 1100);
  assert.equal(result.summary.errorRate, 25);
  assert.equal(result.summary.rps, 0.4);
  assert.equal(result.firstFailure.users, 4);
  assert.equal(diagnose(result).worst, 'GET /products');
  assert.equal(result.summary.cpu, null);
});

test('no breach gives a lower bound and ties do not invent a winner', () => {
  const c = collector(settings.parse(input));
  c.record({ tags: { load: '5', status: '200', name: 'GET /products' }, value: 50, time: '2026-01-01T00:00:00Z' });
  const result = c.finish(10);
  assert.equal(result.summary.sustained, 5);
  assert.equal(result.summary.breach, null);
  assert.match(verdict({ v1: result, v2: result }), /tied/);
});

test('custom targets are bounded, explicit loopback GET paths only', () => {
  const local = { ...input, version: 'v1', scenario: 'local' };
  const targets = { v1: 'http://localhost:3001/products' };
  const valid = config => settings.safeParse(config).success;
  assert.ok(valid({ ...local, targets }));
  assert.ok(valid({ ...local, version: 'both', targets: { ...targets, v2: 'http://127.0.0.1:3002' } }));
  assert.ok(!valid({ ...local, targets, version: 'both' }));
  assert.ok(!valid({ ...local, targets, users: 51 }));
  assert.ok(!valid({ ...local, targets, duration: 31 }));
  assert.ok(!valid({ ...input, targets }));
  for (const host of ['example.com:3001', 'localhost:3010', 'localhost:70000',
    'localhost:3001@example.org', 'localhost:3001/?secret=1', 'localhost:3001/#fragment']) {
    assert.ok(!valid({ ...local, targets: { v1: 'http://' + host } }));
  }
});
