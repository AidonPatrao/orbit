import json
import subprocess
from http.cookiejar import CookieJar
from pathlib import Path
from urllib.request import HTTPCookieProcessor, Request, build_opener

HERE = Path(__file__).resolve().parent
SERVERS = {"v1": "http://localhost:3001", "v2": "http://localhost:3002"}


def run_step(base, users):
    print(f"{base} — {users} users", flush=True)
    admin = build_opener(HTTPCookieProcessor(CookieJar()))

    def api(path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        req = Request(base + path, data, {"Content-Type": "application/json"})
        with admin.open(req, timeout=60) as response:
            return json.load(response)

    api("/auth/login", {"email": "admin@test.com", "password": "admin1234"})
    if api("/admin/reset", {})["status"] != "reset":
        raise RuntimeError("Database reset failed")

    cmd = ["k6", "run", "--quiet", "-e", f"BASE={base}", "-e", f"USERS={users}", "loadtest.js"]
    with subprocess.Popen(cmd, cwd=HERE, stdout=subprocess.PIPE, text=True) as proc:
        try:
            proc.wait(timeout=15)
            raise RuntimeError(f"k6 stopped early (exit {proc.returncode})")
        except subprocess.TimeoutExpired:
            snapshot = api("/metrics")
        output, _ = proc.communicate()
        if proc.returncode:
            raise RuntimeError(f"k6 failed (exit {proc.returncode})")
    metrics = {k: snapshot[k] for k in ("cpuPercent", "memoryMb", "eventLoopLagMs", "pool")}
    return {"users": users, **json.loads(output), "server_metrics": metrics}


def failed(step):
    limits = []
    if step["p95_ms"] is not None and step["p95_ms"] > 2000:
        limits.append("p95_ms")
    if step["error_rate"] > 0.01:
        limits.append("error_rate")
    return "both" if len(limits) == 2 else next(iter(limits), None)


def main():
    for base in SERVERS.values():
        trial = run_step(base, 20)
        if failed(trial) or any(e["error_rate"] != 0 for e in trial["endpoints"].values()):
            raise SystemExit("Trial failed, stopping. " + json.dumps(trial))

    for version, base in SERVERS.items():
        report = dict(version=version, breaking_point_users=None, failed_first=None, steps=[])
        for users in (50, 100, 200, 400, 700, 1000):
            step = run_step(base, users)
            report["steps"].append(step)
            if not report["failed_first"] and failed(step):
                report.update(breaking_point_users=users, failed_first=failed(step))
            (HERE / f"results_{version}.json").write_text(json.dumps(report, indent=2) + "\n")
            print("p95 (ms)", step["p95_ms"], "error rate", step["error_rate"])


if __name__ == "__main__":
    main()
