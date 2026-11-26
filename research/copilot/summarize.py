"""Combine a fresh fixture run with the frozen Phase 4C judgments."""
import argparse
import hashlib
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "retrieval"))
from evaluate import judgments, summary

def read(path):
    return json.loads(Path(path).read_text())

def main():
    parser = argparse.ArgumentParser()
    for name in ("copilot", "postgres", "output"):
        parser.add_argument("--"+name, required=True, type=Path)
    parser.add_argument("--repeat", type=Path)
    args = parser.parse_args()
    data = HERE.parent / "retrieval/data"
    queries = [q for q in read(data/"queries.json") if q["split"] == "test"]
    docs = {d["id"]:d for d in read(data/"corpus.json")}
    benchmark = read(args.copilot)
    rows = read(args.postgres)["variants"]["phase4c-local"]
    def score(rows):
        measures = judgments(queries,{r["id"]:r for r in rows},docs,[1,3,5])
        return {"overall":summary(measures,[1,3,5]), "languageRecallAt5":{
            lang:summary([r for r in measures if r["language"]==lang],[5])["recall@5"] for lang in ("en","hi","hinglish")}}
    replay = benchmark.pop("regression")
    native = {r["id"]:r for r in rows}
    def projection(row):
        return row["status"], [{k:i[k] for k in ("id","page","start","end") if k in i} for i in row["items"][:5]]
    identical = sum(projection(r)==projection(native[r["id"]]) for r in replay)
    repeat = read(args.repeat) if args.repeat else None
    result = {"sameTopFiveAndStatus":identical, "repeatedOrchestrationRowsEqual":repeat["rows"]==benchmark["rows"] if repeat else None,
              "repeatedRetrievalRowsEqual": [projection(r) for r in replay]==[projection(r) for r in repeat["regression"]] if repeat else None,"protocol":read(HERE/"protocol.json"),"scenarioSHA256":hashlib.sha256((HERE/"scenarios.json").read_bytes()).hexdigest(),
              "orchestration":benchmark, "retrievalRegression":score(rows),
              "copilotRetrieval":score(replay), "billedExternalCost":0,
              "costScope":"Local synthetic runs. Electricity and hardware depreciation unmetered."}
    args.output.write_text(json.dumps(result,indent=2,ensure_ascii=False)+"\n")

if __name__=="__main__":
    main()
