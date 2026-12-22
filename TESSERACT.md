# Tesseract judge demo

## One VM, one public URL

Use the dedicated Compose file for judges. Leave the local shop Compose file alone.
The existing dashboard is static HTML, CSS and JavaScript served by Express.
No React build, browser shopping app, public database, public test target or Docker socket is needed.

- Caddy terminates HTTPS and forwards to Express on the private Compose network.
- Express serves the UI, checks PostgreSQL and k6, admits one run at a time and persists JSON reports in PostgreSQL.
- The lab container starts the existing V1 and V2 Express apps as separate child processes in sequence, on ephemeral loopback ports. Each trial and each measured version gets its own newly created PostgreSQL schema, seeded from the same code. The runner verifies schema selection, health, version and metrics, then drops the schema on completion, cancellation or handled failure. Never point this at production. Abrupt VM termination may leave a bench_ schema behind.
- k6 runs as a separate unmodified executable inside the lab container. Only the runner chooses the target. Users cannot submit URLs, scripts or shell options.
- This design avoids two idle API containers and lets the runner terminate a blocked V2 process without affecting the other version. The load generator shares compute with the targets. Treat this as a comparative demo, not a production capacity estimate.

## Deploy

1. Use a Linux VM with Docker Engine and the Compose v2 plugin. Start with at least 2 vCPU and 4 GB RAM. Reserve the VM for this demo. Point a DNS A record (and AAAA only if working) at the VM. Allow inbound TCP 80 and 443, and restrict SSH to organizers. Do not open ports 3010, 3001, 3002 or 5432.
2. From the repository root copy just the needed files. This includes uncommitted work. Substitute your SSH alias.

```sh
tar -czf tesseract-release.tgz .dockerignore compose.judges.yml docker/Caddyfile docker/Tesseract.Dockerfile apps/shop-api/src apps/shop-api/package.json apps/shop-api/package-lock.json loadtests/dashboard.js loadtests/sessions.js
scp tesseract-release.tgz demo-vm:
ssh demo-vm
mkdir -p ~/tesseract && cd ~/tesseract
tar -xzf ~/tesseract-release.tgz
```

3. On the VM, replace the example hostname. Generate the environment file **once**. Keep the existing DB password across restarts. Store the code privately and share only the judge code with judges.

```sh
umask 077
host=lab.your-domain.example
test -f .env || printf 'LAB_HOST=%s\nPUBLIC_ORIGIN=https://%s\nDB_PASSWORD=%s\nJUDGE_CODE=%s\n' "$host" "$host" "$(openssl rand -hex 24)" "$(openssl rand -hex 16)" > .env
docker compose -f compose.judges.yml config --quiet
docker compose -f compose.judges.yml up -d --build --wait
docker compose -f compose.judges.yml ps
curl -fsS "https://$host/api/health"
```

Caddy requests a certificate after DNS resolves. If HTTPS is not ready, check `docker compose -f compose.judges.yml logs --tail=80 edge lab` and retry. The health response should indicate protected mode and limits of 50 users and 30 seconds. An unauthenticated GET of `/api/runs/latest` should return 401. Never publish .env or full Compose config output.

4. Optional AI analysis requires both `ANTHROPIC_API_KEY` and `CLAUDE_MODEL` in the VM's .env. Choose a model available to the account. Restart with `docker compose -f compose.judges.yml up -d`. Only aggregate and per-route statistics are sent to Claude. This incurs provider charges. Without these settings or on an API failure the report labels local heuristic analysis separately. Explanations are hypotheses.
5. Open `https://<LAB_HOST>`, enter the judge code, and click **Connect**. Select **Compare both → Browse & search → 5 users → 6 seconds**. Check both panels and export JSON. Next try **Login storm → 8 users → 12 seconds** to demonstrate event-loop contention. For the checkout flow use 3 users and 10 seconds. V2 alone supports Limited Drop. Use **Stop test** to cancel the active run. Every judge with the shared code can control that run. Rotate the code after the event.
6. Above 20 users the runner executes a separate 20-user smoke test per version before the measured ramps. It checks the HTTP error budget and rejects entirely failing endpoints. Login-heavy workloads can exceed the budget and stop at the trial. Reduce concurrency if that happens. A public worker allows one run at a time, at most 30 starts per hour and at least 15 seconds between starts. These in-memory limits reset on restart. Keep one replica.
7. **Compare saved runs** displays the last completed comparison or matches the last single-version report with the latest opposite-version report having identical inputs. **View recorded comparison** loads the included real local 25-user orders test from recording.json without the API. It is labelled as recorded. To refresh it, export a finished comparison and review the JSON before replacing that file. A separate frontend host keeps this option reachable if the VM is offline.
8. Stop the service with `docker compose -f compose.judges.yml down`. Retain the named volumes for reports and certificates.

## Optional Vercel frontend

Use this when the backup must remain available through a VM outage. Deploy only the dashboard directory. Replace the origin below with the public API hostname. Do not put any secrets in config.js.

```sh
cd apps/shop-api/src/tesseract/public
printf "window.TESSERACT_API = 'https://lab.your-domain.example';\n" > config.js
npx vercel login
npx vercel deploy --prod
```

Choose a static project with the current directory as root, no build command and no framework. Use the stable production domain. Set `PUBLIC_ORIGIN=https://your-project.vercel.app` without a trailing slash in the VM .env, keep LAB_HOST as the API hostname, and run `docker compose -f compose.judges.yml up -d` on the VM. Only that browser origin is permitted. The dashboard sends the judge-entered code in an X-Judge-Code header over HTTPS. It does not persist the code. For same-origin hosting leave config.js at its original empty string. Rebuild after changing static files served by the VM.

## Local development

From the repo root, use Node 22, PostgreSQL 16, and k6 1.0.0. Set DATABASE_URL to a disposable local database with permission to create schemas. Use K6_BIN if k6 is outside PATH. For example, with a fresh local Compose database on an unused port 5432:

```sh
docker compose up -d --wait db
npm ci --prefix apps/shop-api
npm test --prefix apps/shop-api
DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres npm run dashboard --prefix apps/shop-api
```

Open http://127.0.0.1:3010. Keep PUBLIC_ORIGIN unset locally. Local mode binds loopback with 1–1000 VUs and 5–300 seconds. Do not tunnel local mode to the internet. The existing shop servers need not be running.

## API and measurement notes

The frontend checks GET /api/health, then POSTs JSON to /api/runs, polls GET /api/runs/latest once per second, and uses POST /api/runs/:id/stop with an empty JSON object. GET /api/runs/:id retrieves a saved run. GET /api/comparison matches completed reports. Example request body:

```json
{"version":"both","scenario":"orders","users":20,"duration":15,"p95":1000,"errors":5}
```

Versions are v1, v2 and both. Scenarios are browse, orders, login, checkout and drop. Each run ramps from 1 VU for roughly 70% of the duration then holds. Orders and drop share four setup sessions. Checkout uses one login per VU. Durations exclude setup and allow an additional drain period. Summary RPS uses the greater of configured seconds and observed request span. k6 response durations exclude connection establishment. Setup HTTP calls are excluded from the workload metrics. Server peaks sample /metrics about once a second and can include setup login work or miss brief spikes. CPU is the shop process reading capped at 100%. Active pool connections equal total minus idle.

Thresholds default to 1,000 ms p95 and 5% non-2xx responses including timeouts. Results group requests by actual VUs at request start and use nearest-rank percentiles. The first observed load over either limit marks degradation. The preceding passing load is an estimate. Sparse groups can breach on a single slow request. No breach establishes only a lower bound. A first HTTP failure and a latency breach can occur at different loads. The verdict ranks lower error rate first, then lower p95, then higher throughput.

## Test a running localhost API

The local dashboard opens with two empty URL fields. Paste one URL in either field to test a single API, or fill both to compare. You can omit the http:// prefix. Use a read-only GET endpoint such as http://localhost:3001/products and
http://localhost:3002/products. A bare port tests the root page. Use the same
route on each API for a fair comparison. Start with 3 users for 5 seconds.

The runner pins localhost to IPv4 loopback, checks each selected endpoint
for a 2xx response without following redirects, then runs k6 on those paths.
Use ports 1024 to 65535 except 3010. Only test services you control.
Use paths without secrets. URLs are saved with reports. Query strings,
credentials, HTTPS and arbitrary hosts are excluded. No database seeding,
shop authentication or server metrics collection takes place for custom
targets. The local URL mode is disabled on public judge deployments.
