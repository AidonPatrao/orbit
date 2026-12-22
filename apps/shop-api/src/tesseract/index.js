import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import express from 'express';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { pool } from '../db.js';
import { config } from '../config.js';
import { settings, verdict } from './report.js';
import { execute } from './runner.js';

const origin = process.env.PUBLIC_ORIGIN;
const judge = process.env.JUDGE_CODE;
if (origin && (!/^https:\/\/[a-z0-9.-]+$/i.test(origin) || !(judge?.length >= 16))) {
  throw Error('Set a public HTTPS origin and a judge code of at least 16 characters');
}
const hosts = ['localhost', '127.0.0.1', '[::1]'];
if (origin) hosts.push('db');
if (!hosts.includes(new URL(config.databaseUrl).hostname)) {
  throw Error('Tesseract requires a local PostgreSQL database');
}
await pool.query('CREATE TABLE IF NOT EXISTS tesseract_runs (id uuid PRIMARY KEY, created_at timestamptz DEFAULT now(), report jsonb NOT NULL)');
const app = express();
let current, controller, lastRun = 0;
const limits = origin ? { users: 50, duration: 30 } : { users: 1000, duration: 300 };
const starts = [];

app.use((req, res, next) => {
  if (!origin && !['localhost', '127.0.0.1'].includes(req.hostname)) return res.sendStatus(403);
  if (origin && req.headers.origin === origin) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Access-Control-Allow-Headers', 'Content-Type, X-Judge-Code');
    res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
  }
  if (req.method === 'POST' && (!req.is('application/json') ||
    (req.headers.origin && req.headers.origin !== (origin || 'http://' + req.headers.host)))) return res.sendStatus(403);
  res.set('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '2kb' }));
app.use(express.static(fileURLToPath(new URL('./public/', import.meta.url))));

let healthCheck, checkedAt = 0;
app.get('/api/health', async (req, res) => {
  try {
    if (Date.now() - checkedAt > 5000) {
      checkedAt = Date.now();
      healthCheck = Promise.all([
        pool.query('SELECT 1'),
        promisify(execFile)(process.env.K6_BIN || 'k6', ['version'], { timeout: 4000, windowsHide: true }),
      ]);
    }
    await healthCheck;
    res.json({ limits, protected: Boolean(origin), localTargets: !origin });
  } catch {
    res.status(503).json({ error: 'PostgreSQL or k6 unavailable' });
  }
});
app.use('/api', (req, res, next) => {
  if (origin && req.get('X-Judge-Code') !== judge) return res.status(401).json({ error: 'Enter the judge code to connect.' });
  next();
});

async function run(job, signal) {
  let status = 'completed';
  try {
    await execute(job, signal);
  } catch (error) {
    status = signal.aborted ? 'stopped' : 'failed';
    if (!signal.aborted) job.error = error.code === 'ENOENT' ? 'Install k6 or set K6_BIN.' : error.message;
  }
  job.finished = Date.now();
  job.stage = 'Saving';
  try {
    await pool.query('INSERT INTO tesseract_runs (id, report) VALUES ($1, $2)', [job.id, { ...job, status, stage: status }]);
  } catch {
    job.error = 'Unable to persist the report. Check PostgreSQL.';
    status = 'failed';
  }
  job.stage = job.status = status;
}

app.post('/api/runs', (req, res) => {
  const input = settings.safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: input.error.issues[0].message });
  if (origin && input.data.targets) return res.status(403).json({ error: 'Custom URLs require the local dashboard.' });
  if (current?.status === 'running') return res.status(409).json({ error: 'A run is already active' });
  if (input.data.users > limits.users || input.data.duration > limits.duration) {
    return res.status(400).json({ error: 'Workload exceeds server limits' });
  }
  const now = Date.now();
  while (starts.length && starts[0] < now - 3600000) starts.shift();
  if (origin && (now - lastRun < 15000 || starts.length >= 30)) {
    return res.status(429).json({ error: 'Demo run limit reached. Try again later.' });
  }
  starts.push(now);
  lastRun = now;
  controller = new AbortController();
  current = { id: randomUUID(), created: Date.now(), status: 'running', config: input.data, results: {}, trials: {} };
  void run(current, controller.signal);
  res.status(202).json(current);
});

app.post('/api/runs/:id/stop', (req, res) => {
  if (current?.id !== req.params.id || current.status !== 'running') return res.sendStatus(404);
  controller.abort();
  res.json({ status: 'stopping' });
});

app.get('/api/comparison', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT report FROM tesseract_runs
      WHERE report->>'status' = 'completed' ORDER BY created_at DESC LIMIT 1`);
    const latest = rows[0]?.report;
    if (!latest) return res.status(404).json({ error: 'Complete a comparison first.' });
    if (latest.config.version === 'both') return res.json(latest);
    const other = latest.config.version === 'v1' ? 'v2' : 'v1';
    if (latest.config.targets) return res.status(400).json({ error: 'Select Compare both and enter both localhost URLs for a matched comparison.' });
    const previous = await pool.query(`SELECT report FROM tesseract_runs
      WHERE report->>'status' = 'completed' AND report->'config' = $1::jsonb
      ORDER BY created_at DESC LIMIT 1`, [{ ...latest.config, version: other }]);
    const match = previous.rows[0]?.report;
    if (!match) return res.status(404).json({ error: 'Run the other version with identical settings, or select Compare both.' });
    const results = { ...latest.results, ...match.results };
    res.json({
      status: 'completed', created: latest.created, config: { ...latest.config, version: 'both' },
      sources: [latest.id, match.id], results, verdict: verdict(results),
    });
  } catch (err) { next(err); }
});

app.get('/api/runs/:id', async (req, res, next) => {
  const id = req.params.id;
  if (current && (id === 'latest' || current.id === id)) return res.json(current);
  try {
    const result = id === 'latest'
      ? await pool.query('SELECT report FROM tesseract_runs ORDER BY created_at DESC LIMIT 1')
      : await pool.query('SELECT report FROM tesseract_runs WHERE id::text=$1', [id]);
    if (!result.rowCount && id !== 'latest') return res.sendStatus(404);
    res.json(result.rows[0]?.report ?? null);
  } catch (err) { next(err); }
});
app.use((err, req, res, next) => {
  res.status(err.status || 500).json({ error: err.status ? 'Invalid request' : 'Database unavailable' });
});
app.listen(3010, origin && new URL(config.databaseUrl).hostname === 'db' ? '0.0.0.0' : '127.0.0.1', () => console.log('Tesseract http://127.0.0.1:3010'));
