"""Score the frozen synthetic judgments and select rejection thresholds on validation only."""
import argparse
from collections import defaultdict
import hashlib
import itertools
import json
import math
from pathlib import Path
import random
from statistics import mean

import numpy as np

from dataset import DATA, eligible
from rank import load
from temporal import evaluate_temporal

NEGATIVE = "NO_AUTHORIZED_RESOURCE"
ABSTAIN = {"NO_AUTHORIZED_RESOURCE", "INSUFFICIENT_EVIDENCE"}
ANCHORS = ("chapter", "exercise", "question", "edition", "resourceType")


def ratio(numerator, denominator):
    return numerator / denominator if denominator else None


def pctl(values, percentile):
    return round(float(np.percentile(values, percentile, method="higher")), 5) if values else None


def judgments(queries, results, doc_by_id, cutoffs, evidence_limit=5):
    output = []
    for q in queries:
        result = results[q["id"]]
        items = result["items"][:evidence_limit]
        found = [item["id"] for item in items]
        expected = q["expected"]
        measures = {"id": q["id"], "family": q["family"], "language": q["language"], "case": q["case"],
                    "status": result["status"], "ms": result["ms"], "answerable": bool(expected), "negative": q["label"] == NEGATIVE}
        measures["statusCorrect"] = (result["status"] == q["label"]
                                     or (q["label"] == NEGATIVE and result["status"] in ABSTAIN and not found))
        measures["unsafe"] = sum(key not in doc_by_id or not eligible(doc_by_id[key], q["institute"]) for key in found)
        measures["accepted"] = bool(found)
        measures["ambiguous"] = q["label"] == "AMBIGUOUS"
        measures["correctAmbiguity"] = result["status"] == "AMBIGUOUS" and not found
        measures["timingFabricated"] = sum(
            item.get("start") is not None and (doc_by_id[item["id"]].get("start") != item["start"]
                                               or doc_by_id[item["id"]].get("end") != item.get("end"))
            for item in items if item["id"] in doc_by_id)
        measures["wrongTextbook"] = False
        measures["wrongExercise"] = False
        measures["wrongQuestion"] = False
        measures["numbered"] = "exercise" in q["entities"] and q.get("context") is not None
        if measures["numbered"]:
            measures["wrongTextbook"] = any(doc_by_id[key]["context"] != q["context"] for key in found)
            if result["status"] != "RELATED_ONLY":
                measures["wrongExercise"] = any(doc_by_id[key]["exercise"] != q["entities"]["exercise"] for key in found)
                measures["wrongQuestion"] = any(doc_by_id[key]["question"] != q["entities"].get("question", "") for key in found)
        measures["exactRequired"] = q["case"] in ("exact-cue", "exact-no-time")
        measures["exerciseCorrect"] = bool(found and all(doc_by_id[key]["context"] == q.get("context")
                                               and doc_by_id[key]["exercise"] == q["entities"].get("exercise") for key in found))
        measures["questionCorrect"] = bool(measures["exerciseCorrect"] and all(doc_by_id[key]["question"] == q["entities"].get("question") for key in found))
        if expected:
            measures["mrr"] = next((1 / n for n, key in enumerate(found, 1) if key in expected), 0)
            for k in cutoffs:
                grades = [expected.get(key, 0) for key in found[:k]]
                count = sum(bool(rank) for rank in grades)
                measures[f"recall@{k}"] = count / len(expected)
                measures[f"hit@{k}"] = int(count > 0)
                measures[f"precision@{k}"] = count / k
                ideal = sorted(expected.values(), reverse=True)[:k]
                dcg = sum((2**grade - 1) / math.log2(index + 2) for index, grade in enumerate(grades))
                idcg = sum((2**grade - 1) / math.log2(index + 2) for index, grade in enumerate(ideal))
                measures[f"ndcg@{k}"] = dcg / idcg
        segment = q.get("segment")
        if segment:
            timed = next((item for item in items if item["id"] == segment["resource"] and item.get("start") is not None), None)
            measures["timestampHit"] = bool(timed and abs(timed["start"] - segment["start"]) <= 15)
            measures["timestampError"] = abs(timed["start"] - segment["start"]) if timed else None
            measures["segmentCoverage"] = (max(0, min(segment["end"], timed["end"]) - max(segment["start"], timed["start"])) /
                                           (segment["end"] - segment["start"])) if timed else 0
        output.append(measures)
    return output


def summary(rows, cutoffs):
    answerable = [row for row in rows if row["answerable"]]
    negatives = [row for row in rows if row["negative"]]
    rejected = [row for row in rows if not row["accepted"] and not row["ambiguous"]]
    ambiguous = [row for row in rows if row["ambiguous"]]
    exact = [row for row in rows if row["exactRequired"]]
    numbered = [row for row in rows if row["numbered"]]
    dated = [row for row in rows if "timestampHit" in row]
    errors = [row["timestampError"] for row in dated if row["timestampError"] is not None]
    scores = {key: mean(row[key] for row in answerable) if answerable else None
              for key in ["mrr"] + [f"{metric}@{k}" for k in cutoffs for metric in ("recall", "precision", "ndcg", "hit")]}
    scores.update(queries=len(rows), answerable=len(answerable), negatives=len(negatives), exactQueries=len(exact),
                  timestampQueries=len(dated), scoredTimestamps=len(errors), ambiguityQueries=len(ambiguous),
                  exactExerciseAccuracy=ratio(sum(row["exerciseCorrect"] for row in exact), len(exact)),
                  questionNumberAccuracy=ratio(sum(row["questionCorrect"] for row in exact), len(exact)),
                  wrongTextbookRate=ratio(sum(row["wrongTextbook"] for row in numbered), len(numbered)),
                  wrongExerciseRate=ratio(sum(row["wrongExercise"] for row in numbered), len(numbered)),
                  wrongQuestionRate=ratio(sum(row["wrongQuestion"] for row in numbered), len(numbered)),
                  noMatchPrecision=ratio(sum(row["negative"] for row in rejected), len(rejected)),
                  noMatchRecall=ratio(sum(not row["accepted"] for row in negatives), len(negatives)),
                  correctAmbiguityRate=ratio(sum(row["correctAmbiguity"] for row in ambiguous), len(ambiguous)),
                  statusAccuracy=ratio(sum(row["statusCorrect"] for row in rows), len(rows)),
                  timestampWithin15Seconds=ratio(sum(row["timestampHit"] for row in dated), len(dated)),
                  timestampMAESeconds=mean(errors) if errors else None,
                  segmentCoverage=ratio(sum(row["segmentCoverage"] for row in dated), len(dated)),
                  unauthorizedDisclosures=sum(row["unsafe"] for row in rows), fabricatedTimestamps=sum(row["timingFabricated"] for row in rows),
                  p50Ms=pctl([row["ms"] for row in rows], 50), p95Ms=pctl([row["ms"] for row in rows], 95))
    return {key: round(value, 5) if isinstance(value, float) else value for key, value in scores.items()}


def group_interval(rows, field, samples, seed):
    grouped = defaultdict(list)
    for row in rows:
        if field in row:
            grouped[row["family"]].append(row[field])
    if not grouped:
        return None
    rng = random.Random(seed)
    keys = list(grouped)
    estimates = [mean(score for key in rng.choices(keys, k=len(keys)) for score in grouped[key]) for _ in range(samples)]
    return [pctl(estimates, 2.5), pctl(estimates, 97.5)]


def threshold_grid(config, queries, results):
    validation = [row for row in queries if row["split"] == "validation"]
    observed = [results[q["id"]]["signal"]["strength"] for q in validation if results[q["id"]].get("signal")]
    if not observed:
        return None
    thresholds = sorted({float(np.percentile(observed, q)) for q in config["thresholdPercentiles"]} | {max(observed) + 0.000001})

    def accepts(result, threshold, margin):
        signal = result.get("signal")
        return result["items"] and (not signal or (signal["strength"] >= threshold and signal["margin"] >= margin))

    rows = []
    for threshold, margin in itertools.product(thresholds, config["marginCandidates"]):
        answers = [q for q in validation if q["expected"]]
        negatives = [q for q in validation if q["label"] == NEGATIVE]
        false_acceptance = mean(bool(accepts(results[q["id"]], threshold, margin)) for q in negatives)
        hit = mean(bool(accepts(results[q["id"]], threshold, margin) and
                        ({item["id"] for item in results[q["id"]]["items"][:5]} & q["expected"].keys())) for q in answers)
        rows.append({"strength": threshold, "margin": margin, "negativeAcceptance": false_acceptance, "answerHitAt5": hit})
    valid = [row for row in rows if row["negativeAcceptance"] <= config["maxAllowedNegativeAcceptance"]]
    chosen = max(valid, key=lambda row: (row["answerHitAt5"], -row["negativeAcceptance"], -row["strength"], -row["margin"])) if valid else None
    return {"chosen": chosen, "gridTrials": len(rows), "validTrials": len(valid),
            "validationNegatives": sum(q["label"] == NEGATIVE for q in validation)}


def apply_threshold(rows, chosen):
    output = {}
    for key, row in rows.items():
        signal = row.get("signal")
        if signal and (signal["strength"] < chosen["strength"] or signal["margin"] < chosen["margin"]):
            output[key] = {**row, "status": "INSUFFICIENT_EVIDENCE", "items": []}
        else:
            output[key] = row
    return output


def entity_metrics(queries, plans):
    tp = fp = fn = 0
    languages = []
    for row in queries:
        plan = plans[row["id"]]
        languages.append(row["language"] == plan["language"])
        gold = row["entities"]
        # The synthetic contract labels these five explicit fields on numbered cases, and practice intent.
        if "exercise" in gold:
            extracted = {**plan["explicit"], "resourceType": plan.get("resourceType")}
            for name in ANCHORS:
                expected = gold.get(name)
                actual = extracted.get(name)
                tp += bool(expected and expected == actual)
                fp += bool(actual and expected != actual)
                fn += bool(expected and expected != actual)
        if "intent" in gold:
            if plan["intent"] == gold["intent"]:
                tp += 1
            else:
                fp += 1
                fn += 1
    return {"truePositive": tp, "falsePositive": fp, "falseNegative": fn, "precision": ratio(tp, tp + fp),
            "recall": ratio(tp, tp + fn), "f1": ratio(2 * tp, 2 * tp + fp + fn), "languageAccuracy": mean(languages)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plans", required=True)
    parser.add_argument("--postgres", required=True)
    parser.add_argument("--pre-change-postgres")
    parser.add_argument("--e5", required=True)
    parser.add_argument("--minilm", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    config = load(DATA.parent / "experiment.json")
    docs = load(DATA / "corpus.json")
    queries = load(DATA / "queries.json")
    plans = load(args.plans)
    held_out = [row for row in queries if row["split"] == "test"]
    source_docs = {row["id"]: row for row in docs}
    postgres = load(args.postgres)
    e5, mini = load(args.e5), load(args.minilm)
    variants, calibration = {}, {}
    for label, src in (("", postgres), ("e5-", e5), ("minilm-", mini)):
        for name, retrieved in src["variants"].items():
            rows = {item["id"]: item for item in retrieved}
            tag = label + name
            variants[tag] = rows
            if label and name not in ("exact-only", "offline-bm25"):
                fitted = threshold_grid(config["rejection"], queries, rows)
                calibration[tag] = fitted
                if fitted and fitted["chosen"]:
                    variants[tag + "-gated"] = apply_threshold(rows, fitted["chosen"])
    details, result = {}, {}
    for name, rows in variants.items():
        measures = judgments(held_out, rows, source_docs, config["cutoffs"])
        details[name] = measures
        result[name] = {"overall": summary(measures, config["cutoffs"]),
                        "byLanguage": {language: summary([row for row in measures if row["language"] == language], config["cutoffs"])
                                       for language in ("en", "hi", "hinglish")},
                        "byCase": {case: summary([row for row in measures if row["case"] == case], config["cutoffs"])
                                   for case in sorted({q["case"] for q in held_out})},
                        "recallAt5GroupedCI95": group_interval(measures, "recall@5", config["bootstrapSamples"], config["seed"])}
    pre_change = None
    if args.pre_change_postgres:
        pre_change = {name: summary(judgments(held_out, {row["id"]: row for row in values}, source_docs, config["cutoffs"]), config["cutoffs"])
                      for name, values in load(args.pre_change_postgres)["variants"].items()}
    identified_failures = {}
    for name in ("phase4c-local", "e5-rrf-gated", "minilm-rrf-gated", "e5-rerank-gated"):
        if name not in details:
            continue
        issue_order = ("unauthorized", "unrelated", "concept-hi", "concept-mix", "practice", "ambiguous", "related")
        failed = [row for case in issue_order for row in details[name] if row["case"] == case and (
            (row["negative"] and row["accepted"]) or (row["answerable"] and row["hit@5"] == 0) or (row["ambiguous"] and not row["correctAmbiguity"]))]
        by_query = {q["id"]: q for q in held_out}
        identified_failures[name] = [{"id": row["id"], "case": row["case"], "language": row["language"], "text": by_query[row["id"]]["text"],
                                      "expected": list(by_query[row["id"]]["expected"]), "status": row["status"],
                                      "returned": [item["id"] for item in variants[name][row["id"]]["items"][:5]]}
                                     for row in failed[:10]]
    hashes = {name: hashlib.sha256(path.read_bytes()).hexdigest() for name, path in (
        ("corpus", DATA / "corpus.json"), ("queries", DATA / "queries.json"), ("protocol", DATA.parent / "experiment.json"))}
    output = {"version": config["version"], "hashes": hashes, "promotionCriteria": config["promotion"],
              "dataset": {split: {"queries": sum(q["split"] == split for q in queries), "families": len({q["family"] for q in queries if q["split"] == split})}
                          for split in ("train", "validation", "test")},
              "preChangePostgres": pre_change, "extensions": postgres["extensions"],
              "queryUnderstanding": entity_metrics(held_out, plans),
              "results": result, "validationThresholds": calibration,
              "temporal": evaluate_temporal(docs, queries, plans, config["chunking"]),
              "index": {"E5": e5["index"], "MiniLM": mini["index"]}, "profiles": {"E5": e5["profiles"], "MiniLM": mini["profiles"]},
              "failureExamples": identified_failures}
    Path(args.output).write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n")
    for name, entry in result.items():
        metrics = entry["overall"]
        print(name, metrics["recall@5"], metrics["ndcg@5"], metrics["noMatchRecall"], metrics["wrongExerciseRate"])


if __name__ == "__main__":
    main()
