# Compare the local shops

Use two seeded, disposable shop databases on ports 3001 and 3002. These
tests change carts, orders and stock. Reset only disposable data before
comparisons. Use the same machine and test one API at a time.

With k6 on PATH, run this PowerShell smoke test.

```powershell
foreach ($port in 3001,3002) {
  $url = "http://localhost:$port"
  k6 run -e BASE_URL=$url -e BURST=8 loadtests/login-storm.js
  k6 run -e BASE_URL=$url -e TRIAL=1 loadtests/price-check.js
  k6 run -e BASE_URL=$url -e TRIAL=1 loadtests/browse-and-buy.js
}
k6 run -e TRIAL=1 loadtests/noon-drop.js
```

- Compare **login_latency** and **catalog_during_login**. An isolated login
  can take similar time on both APIs. The synchronous v2 bcrypt call stalls
  other requests during a burst. One extra virtual user probes the catalog.
  The shop shows the browser's most recent login and API round-trip times.
- The v1 **expected promo total** check should fail and k6 should exit
  nonzero. The v2 check should pass. Confirm the cart update check succeeds.
- Compare **phase:baseline** and **phase:mixed** on v2. Purchase concurrency
  stays constant while cart traffic ramps on the same two products.
- Compare **phase:shopping** and **name:orders** for browsing. Four seeded
  sessions are shared among virtual users to keep bcrypt out of measured
  shopping traffic. The aggregate HTTP duration includes setup. The browse
  test uses separate shoppers from the drop test to avoid measuring their
  newly expanded order histories.

Run the 20-user trial with TRIAL=1 before a full ramp. Omit BURST and TRIAL
for the full login ramp. Omit TRIAL for the full shopping scenarios. The
browse ramp targets 1,000 concurrent virtual users over five minutes.
Its stop thresholds use cumulative shopping metrics. A short trial or
a single summary cannot establish the exact breaking user count.
