# Offline educational retrieval benchmark

This directory uses fictional data and local inference. It has no application runtime dependency and loads no database credentials from the repository. The separate TypeScript harness in `server/scripts/benchmarkRetrieval.ts` runs only against a database named `phase4c_fixture` with an explicit matching test URL and a private local Unix socket. Keep public model files and generated embeddings outside Git.

## Reproduce on macOS

Use Node 22, PostgreSQL 16 and Python 3.12. From the repository root, install `npm ci --prefix server` and `npm ci --prefix client` if dependencies are missing. Use a disposable database and an isolated Python environment. If a configured Python already satisfies the pins, set `ml_python` directly to it. The measured run used `research/handwriting/.venv/bin/python` with matching package versions.

```sh
python3.12 -m venv research/retrieval/.venv
ml_python="$PWD/research/retrieval/.venv/bin/python"
"$ml_python" -m pip install -r research/retrieval/requirements-models.txt
"$ml_python" research/retrieval/dataset.py
"$ml_python" -m unittest discover -s research/retrieval -p 'test_*.py'
run_dir="$(mktemp -d /private/tmp/mathlogs-4c.XXXXXX)"
mkdir "$run_dir/socket"
pgbin="$(brew --prefix postgresql@16)/bin"
"$pgbin/initdb" -D "$run_dir/data" -U phase_fixture -A trust
"$pgbin/pg_ctl" -D "$run_dir/data" -l "$run_dir/postgres.log" \
  -o "-p 55443 -c listen_addresses='' -c unix_socket_directories=$run_dir/socket" start
"$pgbin/createdb" -h "$run_dir/socket" -p 55443 -U phase_fixture phase4c_fixture

export DATABASE_URL="postgresql://phase_fixture@localhost:55443/phase4c_fixture?host=$run_dir/socket"
export RETRIEVAL_TEST_DATABASE_URL="$DATABASE_URL"
export NODE_ENV=test JWT_SECRET=phase4c-fixture-only REDIS_URL=redis://127.0.0.1:1 GEMINI_API_KEY=fixture-key
(
  cd server
  ./node_modules/.bin/prisma migrate deploy &&
  ./node_modules/.bin/prisma generate &&
  node --import tsx scripts/benchmarkRetrieval.ts "$run_dir/postgres.json" ../research/retrieval/data &&
  node --import tsx --test tests/educationalRetrieval.test.ts tests/educationalRetrieval.postgres.test.ts
)
"$pgbin/pg_ctl" -D "$run_dir/data" -m fast stop

node --import ./server/node_modules/tsx/dist/loader.mjs -e '
const fs = require("node:fs");
const {understandEducationalQuery} = require("./server/src/services/learning/intelligence/query.ts");
const queries = JSON.parse(fs.readFileSync("research/retrieval/data/queries.json"));
console.log(JSON.stringify(Object.fromEntries(queries.map(row => [row.id, understandEducationalQuery(row.text)]))));
' > "$run_dir/plans.json"
```

The download command accepts no dataset input. It fetches and checks only pinned publisher artifacts. The inference command uses validated local files, disables model hub access and sends no content to an API. Allow roughly 1.5 GB of temporary model files for the three models. Choose a writable `weights_dir` and keep it for reruns if desired.

```sh
weights_dir="$run_dir/weights"
for alias in e5 minilm mmarco; do
  "$ml_python" research/retrieval/models.py --model "$alias" --weights-dir "$weights_dir" --download
done
for alias in e5 minilm; do
  "$ml_python" research/retrieval/models.py --model "$alias" --weights-dir "$weights_dir" \
    --input research/retrieval/data/model-input.json --output "$run_dir/$alias.json" --threads 4
done
"$ml_python" research/retrieval/rank.py --plans "$run_dir/plans.json" --vectors "$run_dir/e5.json" \
  --output "$run_dir/e5-initial.json" --pairs "$run_dir/pairs.json"
"$ml_python" research/retrieval/models.py --model mmarco --weights-dir "$weights_dir" \
  --input "$run_dir/pairs.json" --output "$run_dir/mmarco.json" --threads 4
"$ml_python" research/retrieval/rank.py --plans "$run_dir/plans.json" --vectors "$run_dir/e5.json" \
  --reranker "$run_dir/mmarco.json" --output "$run_dir/e5-ranks.json"
"$ml_python" research/retrieval/rank.py --plans "$run_dir/plans.json" --vectors "$run_dir/minilm.json" \
  --output "$run_dir/minilm-ranks.json"
"$ml_python" research/retrieval/evaluate.py --plans "$run_dir/plans.json" --postgres "$run_dir/postgres.json" \
  --e5 "$run_dir/e5-ranks.json" --minilm "$run_dir/minilm-ranks.json" --output "$run_dir/results.json"
"$ml_python" research/retrieval/units.py --manifest "$run_dir/units.json" --model-input "$run_dir/unit-input.json"
"$ml_python" research/retrieval/models.py --model e5 --weights-dir "$weights_dir" \
  --input "$run_dir/unit-input.json" --output "$run_dir/unit-vectors.json" --threads 4
```

The MPS experiment uses the same E5 command with `--device mps` and a separate output file. Use CPU if MPS is unavailable. Research ranking timings cover the offline Python comparison pass and exclude encoder and reranker computation. The model runner records inference timings separately. Coverage, ranking and abstention use validation thresholds fixed before scoring held-out labels. The generated files are ignored by Git. Their hashes are recorded in the [phase evidence](../../docs/ai-transformation/evidence/phase-4c-local-results.json).
