# M2 authentication performance evaluation plan

No Express versus FastAPI authentication comparison has run. M1 health timing and the M2A compatibility probe do not measure login capacity. Keep this plan separate from measured results.

After approval, benchmark both runtimes against equivalent isolated fixture snapshots and the same CPU budget, worker count, pool limits, bcrypt cost, token claims and credential mix. Warm up, run steady sequential and concurrent workloads, and record request counts, errors, throughput, CPU, peak RSS and P50/P95/P99. Report database statements and checkout wait, blocked sessions, rollback and pool recovery. Separate bcrypt and JWT microbenchmarks from HTTP login, session lookup, policy and refresh workloads. Include invalid credentials, same-session retries and load from independent synthetic accounts. Repeat multiple runs and report variance. Compare operating limits only after confirming equivalent security and authorization behavior.
