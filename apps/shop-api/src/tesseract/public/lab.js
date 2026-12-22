const $ = s => document.querySelector(s);
const form = $('form');
const fields = form.elements;
const api = window.TESSERACT_API;
let limits = { users: 1000, duration: 300 };

function sourceChanged() {
  const local = $('#mode').value === 'local';
  $('#urls').hidden = !local;
  fields.version.parentElement.hidden = local;
  fields.scenario.disabled = local;
  fields.scenario.parentElement.hidden = local;
  fields.users.max = local ? 50 : limits.users;
  fields.duration.max = local ? 30 : limits.duration;
  fields.users.title = 'Maximum ' + fields.users.max + ' users';
  fields.duration.title = 'Maximum ' + fields.duration.max + ' seconds';
  $('#hint').textContent = local
    ? 'Paste one URL to test it or two to compare. Example: localhost:3001/products. HTTP GET only, up to 50 users for 30 seconds.'
    : 'Select My localhost URLs to test your running application.';
}
$('#mode').onchange = sourceChanged;
sourceChanged();
const esc = v => String(v).replaceAll('&', '&amp;').replaceAll('<', '&lt;');
const fmt = v => v == null ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: 2 });
let job, polling, recording = false, connected = false, file;
const metrics = [
  ['p95', 'P95 latency', 'ms'], ['errorRate', 'Error rate', '%'],
  ['rps', 'Throughput', 'req/s', true], ['sustained', 'Last passing load', 'VU', true],
  ['avg', 'Average', 'ms'], ['min', 'Minimum', 'ms'], ['max', 'Maximum', 'ms'],
  ['p90', 'P90 latency', 'ms'], ['count', 'Total requests', '', true], ['failed', 'Failed requests', ''],
  ['cpu', 'Peak CPU', '%'], ['memory', 'Peak memory', 'MB'], ['pool', 'Peak active connections', ''],
  ['waiting', 'Peak waiting connections', ''], ['lag', 'Peak event-loop lag', 'ms'],
];

async function request(path, body) {
  const res = await fetch(api + '/api/' + path, {
    signal: AbortSignal.timeout(7000), method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Judge-Code': $('#code').value },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw Error((await res.json().catch(() => ({}))).error || 'HTTP ' + res.status);
  return res.json();
}

function bars(results, [key, title, unit]) {
  const max = Math.max(...Object.values(results).map(r => r.summary[key]), 0.001);
  return `<article><h3>${title}</h3>` + Object.entries(results).map(([v, r]) => {
    const value = r.summary[key];
    return `<div class="bar ${v}" title="${title} · ${fmt(value)} ${unit}">${v.toUpperCase()}
      <div class="track"><div class="fill" style="width:${100 * value / max}%"></div></div>
      <b>${fmt(value)} ${unit}</b></div>`;
  }).join('') + '</article>';
}

function chart(results, key, label, unit, threshold) {
  const points = Object.values(results).flatMap(r => r.curve);
  const top = Math.max(1, ...points.map(p => p[key])) * 1.12;
  const peak = Math.max(...points.map(p => p.users));
  const x = n => 57 + 420 * n / peak;
  const y = n => 190 - 165 * n / top;
  const article = document.createElement('article');
  article.innerHTML = `<h3>${label} by virtual users · ${unit}</h3>
    <svg viewBox="0 0 500 226" role="img" aria-label="${label} by virtual users">
    ${[0, 0.5, 1].map(t => `<path stroke="#283446" d="M57 ${y(t * top)}h420"/>
      <text x="48" y="${y(t * top) + 4}" text-anchor="end">${fmt(t * top)}</text>
      <text x="${x(t * peak)}" y="212" text-anchor="middle">${fmt(t * peak)} VU</text>`).join('')}
    ${threshold <= top ? `<path d="M57 ${y(threshold)}h420" stroke="#ff9999" stroke-dasharray="4 5"/>` : ''}
    ${Object.entries(results).map(([v, r]) => `<g class="${v}"><polyline fill="none" stroke="currentColor" stroke-width="2.5"
      points="${r.curve.map(p => x(p.users) + ',' + y(p[key])).join(' ')}"/>
      ${r.curve.map(p => `<circle cx="${x(p.users)}" cy="${y(p[key])}" r="${r.summary.breach === p.users ? 6 : 3}" fill="currentColor"/>`).join('')}</g>`).join('')}
    </svg><div class="tip">Move over the chart · Limit ${threshold} ${unit}</div>`;
  const svg = article.querySelector('svg');
  svg.onpointermove = event => {
    const rect = svg.getBoundingClientRect();
    const users = ((event.clientX - rect.left) * 500 / rect.width - 57) / 420 * peak;
    article.querySelector('.tip').textContent = Object.entries(results).map(([v, r]) => {
      const p = r.curve.reduce((a, b) => Math.abs(a.users - users) <= Math.abs(b.users - users) ? a : b);
      return `${v.toUpperCase()} · ${p.users} VU · ${fmt(p[key])} ${unit} (${p.count} req)`;
    }).join('   /   ');
  };
  return article;
}

function table(results) {
  return '<article class="scroll"><table><tr><th>Metric</th><th>V1</th><th>V2</th></tr>' +
    metrics.map(([key, title, unit, high]) => {
      const values = ['v1','v2'].map(v => results[v]?.summary[key]);
      return '<tr><td>' + title + '</td>' + values.map((n, i) => {
        const other = values[1 - i];
        const wins = n != null && other != null && (high ? n > other : n < other);
        return `<td class="${wins ? 'best' : ''}">${wins ? '◆ ' : ''}${fmt(n)} ${n == null ? '' : unit}</td>`;
      }).join('') + '</tr>';
    }).join('') + '</table></article>';
}

function failure(f) {
  return f ? `First failure · ${f.route} · ${f.status || 'network / timeout'} at ${f.users} VU` : 'No HTTP failures observed';
}

function analysis([v, r]) {
  const s = r.summary;
  return `<article><h3 class="${v}">${v.toUpperCase()} · ${s.breach == null ? 'No breach through ' + s.peak + ' VU' : 'First breach at ' + s.breach + ' VU'}</h3>
    <p>${failure(r.firstFailure)}</p>
    <p>Slowest p95 · ${r.analysis.slow}<br>Highest error rate · ${r.analysis.worst || 'None'}</p>
    <h4>Likely causes & next checks</h4>${r.analysis.notes.map(n => '<p>' + n + '</p>').join('')}
    <div class="scroll"><table><tr><th>Endpoint</th><th>P95</th><th>Errors</th></tr>
    ${r.endpoints.map(e => `<tr><td>${e.route}</td><td>${fmt(e.p95)} ms</td><td>${fmt(e.errorRate)}%</td></tr>`).join('')}</table></div></article>`;
}

function render() {
  const active = job?.status === 'running';
  const config = job?.config;
  const live = job?.live;
  $('fieldset').disabled = active || recording;
  $('fieldset button').disabled = !connected;
  $('#compare').hidden = recording || !connected || active;
  $('#stop').hidden = !active;
  $('#json').hidden = !job || active;
  $('#backup').textContent = recording ? 'Return to live testing' : 'View recorded comparison';
  $('#status').textContent = recording ? 'RECORDED DEMO · Saved k6 results' : active ?
    `${live.version.toUpperCase()} · ${live.trial ? '20-user trial' : 'Measured run'} · ${job.stage}` :
    job?.status?.toUpperCase() || (connected ? 'Ready to test' : 'Connect to run live tests');
  const progress = $('progress');
  progress.hidden = !active;
  progress.removeAttribute('value');
  $('#details').textContent = config ? `${config.scenario} · ${config.users} VU · ${config.duration}s per version · ${new Date(job.created).toLocaleString()}` : '';
  if (config?.targets) {
    $('#details').textContent += ' / ' + Object.values(config.targets).join(' vs ');
  }
  if (active && live?.started) {
    progress.value = Math.min(0.99, (Date.now() - live.started) / 1000 / live.duration);
    $('#details').textContent = `${live.vus ?? '—'}/${live.users} VU · ${live.requests} requests · Latest ${fmt(live.latest)} ms · Avg ${fmt(live.avg)} ms · Errors ${live.requests ? fmt(100 * live.failed / live.requests) : '—'}% · ${failure(live.firstFailure)}`;
  }
  $('#error').textContent = job?.error || '';
  const report = $('#report');
  const results = job?.results || {};
  if (!Object.keys(results).length) {
    report.innerHTML = `<article class="empty"><h2>${active ? 'Collecting samples…' : 'Compare two releases'}</h2>
      <p>${active ? 'Charts appear after each measured version finishes.' : 'Choose a workload and run a test, or explore a recorded comparison.'}</p>
      <p>Runs above 20 users start with a separate 20-user trial.</p></article>`;
    return;
  }
  if (!active) {
    if (file) URL.revokeObjectURL(file);
    file = URL.createObjectURL(new Blob([JSON.stringify(job)], { type: 'application/json' }));
    $('#json').href = file;
  }
  report.innerHTML = `<h2>${job.verdict || 'Performance overview'}</h2>
    <div class="cards">${metrics.slice(0, 4).map(m => bars(results, m)).join('')}</div>
    <h2>Load response</h2><div class="grid" id="plots"></div>
    <p>Last passing load is the highest sampled VU count before the first breach. Sparse samples can be noisy. A run without a breach gives a lower bound.</p>
    ${config.targets ? '<p>Local URL run. Server metrics are unavailable.</p>' :
      '<h2>Server peaks</h2><div class="grid">' + metrics.slice(10, 12).map(m => bars(results, m)).join('') + '</div>'}
    <h2>Metrics</h2><p>◆ marks the preferred value. Resource peaks show demand. Compare runs at equivalent load.</p>${table(results)}
    <h2>Endpoint analysis</h2><div class="grid">${Object.entries(results).map(analysis).join('')}</div>
    ${job.ai ? '<article class="ai"><h3>Claude · Likely causes</h3>' + esc(job.ai) + '</article>' : '<p>' + (job.aiError || 'Local rule-based analysis · Claude not enabled') + '</p>'}`;
  $('#plots').append(chart(results, 'p95', 'P95 latency', 'ms', config.p95), chart(results, 'errorRate', 'Errors', '%', config.errors));
}

async function refresh() {
  clearTimeout(polling);
  try {
    const next = await request('runs/latest');
    if (recording) return;
    job = !connected && next?.status !== 'running' && $('#mode').value === 'local' ? null : next;
    connected = true;
    render();
    if (job?.status === 'running') polling = setTimeout(refresh, 1000);
  } catch (e) { offline(e); }
}

function offline(e) {
  connected = false;
  if (recording) return;
  render();
  $('#status').textContent = 'Live connection unavailable';
  $('#error').textContent = e.message;
  $('#gate').hidden = false;
}

async function connect() {
  try {
    const health = await request('health');
    limits = health.limits;
    $('#remote').hidden = Boolean(health.localTargets);
    $('#source').hidden = !health.localTargets;
    if (!health.localTargets) $('#mode').value = 'demo';
    sourceChanged();
    $('#gate').hidden = !health.protected;
    $('#code').placeholder = 'Judge code';

    if (health.protected && !$('#code').value) return render();
    await refresh();
  } catch (e) { offline(e); }
}

form.onsubmit = async e => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  if ($('#mode').value === 'local') {
    data.scenario = 'local';
    data.targets = {};
    for (const v of ['v1', 'v2']) {
      const value = $('#' + v).value.trim();
      if (value) data.targets[v] = /^(localhost|127\.0\.0\.1):/.test(value) ? 'http://' + value : value;
    }
    const versions = Object.keys(data.targets);
    if (!versions.length) {
      $('#error').textContent = 'Paste a localhost URL before running a test.';
      $('#v1').focus();
      return;
    }
    data.version = versions.length === 2 ? 'both' : versions[0];
  }
  for (const key of ['users', 'duration', 'p95', 'errors']) data[key] = Number(data[key]);
  $('fieldset').disabled = true;
  try {
    await request('health');
    job = await request('runs', data);
    render();
    await refresh();
  } catch (error) {
    render();
    $('#error').textContent = error.message;
  }
};
fields.scenario.onchange = () => {
  if (fields.scenario.value === 'drop') fields.version.value = 'v2';
};
$('#stop').onclick = async () => {
  try { await request('runs/' + job.id + '/stop', {}); await refresh(); }
  catch (e) { $('#error').textContent = e.message; }
};
$('#backup').onclick = async () => {
  clearTimeout(polling);
  if (recording) {
    recording = false;
    job = null;
    return connect();
  }
  try {
    job = await (await fetch('recording.json')).json();
    recording = true;
    render();
  } catch (e) { $('#error').textContent = e.message; }
};
$('#compare').onclick = async () => {
  try {
    job = await request('comparison');
    render();
    $('#status').textContent = 'Saved comparison' + (job.sources ? ' / Two matching single runs' : '');
  } catch (e) { $('#error').textContent = e.message; }
};
$('#connect').onclick = connect;
$('fieldset button').disabled = true;
connect();
