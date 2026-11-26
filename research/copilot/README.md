# Reproduce the Copilot evaluation

Use Node 22, Python 3 with NumPy for the existing Phase 4C scorer, and PostgreSQL 16. Install the locked server and client packages with `npm ci --prefix server` and `npm ci --prefix client` as needed. The runtime planner itself uses only the Python standard library.

From the repository root, follow the [Phase 4C database setup](../retrieval/README.md) through migration and Prisma generation. Keep the private socket cluster running and preserve its exported fixture environment. The seed helper refuses database names and socket paths outside that disposable setup. No provider token, real roster or institute channel is needed. The existing test bootstrap may require a dummy Gemini key.

```sh
python3 research/retrieval/dataset.py
python3 research/copilot/scenarios.py > "$run_dir/scenarios.json"
cmp "$run_dir/scenarios.json" research/copilot/scenarios.json
python3 -m unittest discover -s research/copilot
(
  cd server
  node --import tsx scripts/benchmarkRetrieval.ts "$run_dir/postgres.json" ../research/retrieval/data &&
  node --import tsx scripts/benchmarkCopilot.ts "$run_dir/copilot.json" &&
  node --import tsx scripts/benchmarkCopilot.ts "$run_dir/repeat.json" &&
  node --import tsx --test tests/studentCopilot.postgres.test.ts tests/educationalRetrieval.postgres.test.ts
)
"$ml_python" research/copilot/summarize.py --postgres "$run_dir/postgres.json" \
  --copilot "$run_dir/copilot.json" --repeat "$run_dir/repeat.json" --output "$run_dir/report.json"
(cd client && ./node_modules/.bin/vitest run src/pages/LearningLibrary.test.tsx)
"$pgbin/pg_ctl" -D "$run_dir/data" -m fast stop
```

Each run seeds new fictional tenants. Fixture resource IDs share a fresh prefix and a stable sort suffix so that equal lexical scores have reproducible ordering. The 108 scenario expectations and 12 families are evaluation-only. The 240 query replay uses the unchanged Phase 4C labels. The benchmark compares the planner to a schema-shaped single-intent mock based on the Phase 4C parser. It calls no model. Inspect per-case results as well as the aggregate. A fresh independent teacher evaluation is still required.
