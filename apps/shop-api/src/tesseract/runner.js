import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { pool } from '../db.js';
import { config } from '../config.js';
import { collector, diagnose, verdict } from './report.js';

const script = fileURLToPath(new URL('../../../../loadtests/dashboard.js', import.meta.url));
const binary = process.env.K6_BIN || 'k6';

async function prepareShop(schema, version, signal, onSpawn) {
  const url = new URL(config.databaseUrl);
  url.searchParams.set('options', '-csearch_path=' + schema);
  const child = fork(new URL('./target.js', import.meta.url), [], {
    env: {
      ...process.env, DATABASE_URL: url.href, TEST_SCHEMA: schema, APP_VERSION: version,
      JWT_SECRET: randomUUID(), LOGIN_MODE: '', DB_POOL_MAX: '', PRICING_MODE: '',
    },
  });
  onSpawn(child);
  const ready = AbortSignal.any([signal, AbortSignal.timeout(45000)]);
  const [target] = await Promise.race([
    once(child, 'message', { signal: ready }),
    once(child, 'exit', { signal: ready }).then(() => { throw Error('Shop setup failed'); }),
  ]);
  return target;
}

async function measure(job, version, users, duration, signal) {
  const local = job.config.targets?.[version];
  const schema = local ? null : 'bench_' + randomUUID().replaceAll('-', '');
  if (schema) await pool.query('CREATE SCHEMA ' + schema);
  let child, k6, timer, polling;
  const data = collector(job.config);
  try {
    signal.throwIfAborted();
    const target = local ? new URL(local) :
      await prepareShop(schema, version, signal, process => { child = process; });
    const endpoint = 'http://127.0.0.1:' + target.port + '/metrics';
    let sampling = false;
    async function sample() {
      if (sampling || signal.aborted || local) return;
      sampling = true;
      try {
        const m = await (await fetch(endpoint, { signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]) })).json();
        const point = {
          time: Date.now(), cpu: m.cpuPercent, memory: m.memoryMb,
          pool: m.pool.total - m.pool.idle, capacity: target.max,
          waiting: m.pool.waiting, lag: m.eventLoopLagMs,
        };
        data.system.push(point);
        if (data.live === job.live) job.live.system = point;
      } catch {
        // A blocked event loop can delay telemetry beyond the sample interval.
      } finally {
        sampling = false;
      }
    }
    if (!local) {
      const health = await fetch(endpoint.replace('/metrics', '/health'), { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
      if (!health.ok || (await health.json()).version !== version) throw Error('Shop readiness check failed');
      // Discard startup CPU from schema creation and bcrypt seeding.
      await sample();
      if (!data.system.pop()) throw Error('Shop metrics unavailable');
    }
    job.stage = 'Running k6';
    const start = Date.now();
    job.live.started = start;
    Object.assign(data.live, job.live);
    job.live = data.live;
    if (!local) polling = setInterval(sample, 1000);
    k6 = spawn(binary, ['run', '--quiet', '--no-summary', '--no-usage-report', '--out', 'json=-',
      '--address', '', '-e', 'SHOP_PORT=' + target.port, '-e', 'JOURNEY=' + job.config.scenario,
      '-e', 'LOCAL_PATH=' + (local ? target.pathname : '/'), '-e', 'TARGET_VUS=' + users, '-e', 'SECONDS_TOTAL=' + duration, script], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP,
        HOME: process.env.HOME, TEST_USER_PASSWORD: config.testUserPassword,
      },
    });
    let error = '', invalid = false;
    k6.stderr.on('data', chunk => { error = (error + chunk).slice(-500); });
    const lines = createInterface({ input: k6.stdout });
    lines.on('line', line => {
      try {
        const point = JSON.parse(line);
        if (point.type !== 'Point') return;
        if (point.metric === 'http_req_duration') data.record(point.data);
        if (point.metric === 'vus') {
          data.live.vus = point.data.value;
          data.timeline.push({ time: point.data.time, vus: point.data.value, requests: data.live.requests });
        }

      } catch { invalid = true; }
    });
    let timeout = false;
    timer = setTimeout(() => { timeout = true; k6.kill('SIGKILL'); }, (duration + 55) * 1000);
    const [code] = await once(k6, 'close', { signal });
    if (timeout) throw Error('k6 exceeded its time limit');
    if (code !== 0) throw Error('k6 failed: ' + error);
    if (invalid) throw Error('Invalid k6 JSON stream');
    if (child && child.exitCode !== null) throw Error('Test shop exited unexpectedly');
    clearInterval(polling);
    await sample();
    const result = data.finish(duration);
    result.analysis = diagnose(result);
    return result;
  } finally {
    clearTimeout(timer);
    clearInterval(polling);
    if (k6?.pid && k6.exitCode === null) k6.kill('SIGKILL');
    if (child?.pid && child.exitCode === null && !child.signalCode) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
    if (schema) await pool.query('DROP SCHEMA ' + schema + ' CASCADE');
  }
}

async function explain(job, signal) {
  if (!process.env.ANTHROPIC_API_KEY || !process.env.CLAUDE_MODEL) return;
  job.stage = 'Analyzing';
  const aggregates = Object.fromEntries(Object.entries(job.results).map(([v, r]) =>
    [v, { summary: r.summary, endpoints: r.endpoints }]));
  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: process.env.CLAUDE_MODEL, max_tokens: 500,
        messages: [{ role: 'user', content: 'Explain likely performance bottlenecks and rank fixes in under 130 words. Treat causes as hypotheses. Latencies in ms, errorRate in percent, system metrics are sampled peaks. ' + JSON.stringify(aggregates) }],
      }),
    });
    if (!response.ok) throw Error('Claude unavailable');
    job.ai = (await response.json()).content.find(part => part.type === 'text')?.text;
  } catch {
    job.aiError = 'Claude unavailable. Showing local analysis.';
  }
}

export async function execute(job, signal) {
  const { version, users, duration } = job.config;
  const versions = version === 'both' ? ['v1', 'v2'] : [version];
  if (job.config.targets) {
    // Check the exact paths on loopback before putting load on either version.
    for (const v of versions) {
      const url = new URL(job.config.targets[v]);
      url.hostname = '127.0.0.1';
      job.stage = 'Checking localhost';
      job.live = { version: v };
      const response = await fetch(url, {
        redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      }).catch(() => { throw Error('Cannot reach ' + v + ' at ' + url.href + '. Check the port and server.'); });
      await response.body?.cancel();
      if (!response.ok) throw Error(v + ' returned HTTP ' + response.status + ' at ' + url.href + '. Use a direct GET endpoint that returns 2xx.');
    }
  }
  for (const trial of users > 20 ? [true, false] : [false]) {
    for (const v of versions) {
      signal.throwIfAborted();
      job.stage = job.config.targets ? 'Preparing localhost test' : 'Seeding isolated shop';
      job.live = { version: v, trial, users: trial ? 20 : users, duration: trial ? 6 : duration };
      const result = await measure(job, v, job.live.users, job.live.duration, signal);
      if (trial) {
        job.trials[v] = result.summary;
        if (result.summary.errorRate > job.config.errors || result.endpoints.some(e => e.failed === e.count)) {
          throw Error('Trial failed on ' + v + '. Reduce load or check endpoint errors.');
        }
      } else job.results[v] = result;
    }
  }
  job.verdict = verdict(job.results);
  await explain(job, signal);
  signal.throwIfAborted();
}
