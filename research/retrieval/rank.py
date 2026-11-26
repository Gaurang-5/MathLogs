"""Offline hybrid ranking and versioned vector index for the synthetic corpus."""
import argparse
from collections import Counter
from dataclasses import dataclass
import hashlib
import json
import math
from pathlib import Path
import re
import time
import unicodedata

import numpy as np

from dataset import DATA, eligible


def load(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def tokens(text):
    text = unicodedata.normalize("NFKC", text).casefold()
    # Keep marks attached to words in Indic scripts.
    words, word = [], ""
    for character in text:
        if unicodedata.category(character)[0] in "LMN":
            word += character
        elif word:
            words.append(word)
            word = ""
    return words + ([word] if word else [])


def passage(row):
    return f"{row['title']}. {row['text']}"


@dataclass(frozen=True)
class VectorRecord:
    revision: str
    provenance: str
    institute: str
    vector: np.ndarray


class ResearchIndex:
    """In-memory exact cosine index. Query-time visibility never comes from the index."""
    def __init__(self):
        self.entries = {}

    def reconcile(self, documents, vectors, encoded_digests):
        next_entries = {}
        for row in documents:
            if not eligible(row, row["reader"]):
                continue
            raw = vectors.get(row["id"])
            if raw is None:
                continue
            content = passage(row).encode()
            revision = hashlib.sha256(content).hexdigest()
            if encoded_digests.get(row["id"]) != revision:
                continue
            previous = self.entries.get(row["id"])
            if previous and previous.revision == revision and previous.institute == row["institute"] and previous.provenance == row["source"]:
                next_entries[row["id"]] = previous
            else:
                value = np.asarray(raw, dtype=np.float32)
                if value.ndim != 1 or value.size < 1 or not np.isfinite(value).all():
                    raise ValueError("Malformed embedding")
                next_entries[row["id"]] = VectorRecord(revision, row["source"], row["institute"], value)
        self.entries = next_entries

    def cosine(self, query, candidates, institute, split):
        # Only rows freshly allowed for this reader are permitted into the matrix.
        query_vec = np.asarray(query, dtype=np.float32)
        row_ids, vectors = [], []
        for row in candidates:
            if row["split"] != split or not eligible(row, institute):
                continue
            record = self.entries.get(row["id"])
            digest = hashlib.sha256(passage(row).encode()).hexdigest()
            if record is None or record.institute != row["institute"] or record.revision != digest or record.provenance != row["source"]:
                continue
            row_ids.append(row["id"])
            vectors.append(record.vector)
        if not vectors:
            return {}
        return dict(zip(row_ids, (np.stack(vectors) @ query_vec).astype(float)))


def scope(documents, q, plan, hard=True, related=False):
    candidates = [doc for doc in documents if doc["split"] == q["split"] and eligible(doc, q["institute"])]
    if not hard:
        return candidates
    expected = plan["explicit"]
    types = {"video": {"VIDEO", "ANNOTATION", "TRANSCRIPT"}, "pdf": {"PDF"}, "notes": {"NOTE", "TEXT"}, "practice": {"NOTE", "PDF", "TEXT"}}
    candidates = [row for row in candidates if
                  all(str(row[name]).casefold() == expected[name] for name in ("subject", "grade", "board", "textbook", "edition", "chapter") if name in expected)
                  and (not plan.get("resourceType") or row["kind"] in types[plan["resourceType"]])]
    if plan.get("resourceType") == "practice":
        candidates = [row for row in candidates if re.search(r"practice|worksheet|अभ्यास", row["title"], re.I)]
    if related:
        return [row for row in candidates if not row["exercise"]]
    return [row for row in candidates if all(row[key] == expected[key] for key in ("exercise", "question") if key in expected)]


def order(scores):
    return sorted(scores, key=lambda key: (-scores[key], key))


def minmax(scores):
    if not scores:
        return {}
    low, high = min(scores.values()), max(scores.values())
    return {key: (score - low) / (high - low) if high != low else 1.0 for key, score in scores.items()}


def bm25(candidates, terms, counts):
    if not candidates or not terms:
        return {}
    n = len(candidates)
    average = sum(sum(counts[row["id"]].values()) for row in candidates) / n or 1
    idf = {term: math.log(1 + (n - count + 0.5) / (count + 0.5)) for term in terms
           if (count := sum(term in counts[row["id"]] for row in candidates))}
    output = {}
    for row in candidates:
        row_id = row["id"]
        tally = counts[row_id]
        norm = 1.2 * (0.25 + 0.75 * sum(tally.values()) / average)
        score = sum(idf[term] * tally[term] * 2.2 / (tally[term] + norm) for term in idf if term in tally)
        if score > 0.0:
            output[row_id] = score
    return output


def combine(lexical, semantic, config, method):
    if method == "weighted":
        left, right = minmax(lexical), minmax(semantic)
        return {key: config["lexicalWeight"] * left.get(key, 0) + config["semanticWeight"] * right.get(key, 0)
                for key in left.keys() | right.keys()}
    scores = Counter()
    for source in (lexical, semantic):
        for rank, key in enumerate(order(source), 1):
            scores[key] += 1 / (config["rrfConstant"] + rank)
    return scores


def plan_status(q, plan, documents):
    allowed = scope(documents, q, plan)
    identity = {(row["context"], row["chapter"]) for row in allowed}
    if plan.get("conflicts") or (plan["numbered"] and len(identity) > 1):
        return "AMBIGUOUS", []
    if plan["numbered"] and allowed:
        return "EXACT", allowed
    if plan["numbered"]:
        return "RELATED_ONLY", scope(documents, q, plan, related=True)
    return "RANK", allowed


def response(q, status, ranked, scores, document_by_id, elapsed, confidence=None):
    items = []
    for key in ranked[:8]:
        doc = document_by_id[key]
        item = {"id": key, "score": float(scores.get(key, 0)), "page": doc.get("page")}
        if status != "RELATED_ONLY" and doc.get("start") is not None:
            item.update(start=doc["start"], end=doc["end"])
        items.append(item)
    if status == "EXACT":
        status = "TIMESTAMP_UNAVAILABLE" if any(document_by_id[key]["kind"] == "VIDEO" for key in ranked) and not any("start" in row for row in items) else "FOUND"
    if not items and status in ("RANK", "RELATED_ONLY"):
        status = "NO_AUTHORIZED_RESOURCE"
    if status == "RANK":
        status = "FOUND"
    return {"id": q["id"], "status": status, "items": items, "ms": round(elapsed, 6), "signal": confidence}


def bench(documents, queries, plans, encoded, config, reranked=None):
    by_id = {row["id"]: row for row in documents}
    counts = {row["id"]: Counter(tokens(passage(row))) for row in documents if eligible(row, row["reader"])}
    model_input = DATA / "model-input.json"
    if hashlib.sha256(model_input.read_bytes()).hexdigest() != encoded["profile"]["inputSha256"]:
        raise ValueError("Embeddings do not match the frozen corpus and query input")
    digests = {row["id"]: hashlib.sha256(row["text"].encode()).hexdigest() for row in load(model_input)["documents"]}
    index = ResearchIndex()
    start = time.perf_counter()
    index.reconcile(documents, encoded["documents"], digests)
    update_ms = (time.perf_counter() - start) * 1000
    start = time.perf_counter()
    index.reconcile(documents, encoded["documents"], digests)
    reuse_ms = (time.perf_counter() - start) * 1000
    variants = {name: [] for name in ("exact-only", "offline-bm25", "dense", "dense-with-constraints", "weighted", "rrf", "rrf-without-expansion")}
    if reranked is not None:
        variants["rerank"] = []
    pairs = []
    for q in queries:
        start = time.perf_counter()
        plan = plans[q["id"]]
        status, candidates = plan_status(q, plan, documents)
        base_terms = plan["terms"]
        all_terms = list(dict.fromkeys(base_terms + plan["expansionTerms"]))
        lexical_raw = bm25(candidates, base_terms, counts)
        lexical = bm25(candidates, all_terms, counts)
        dense = index.cosine(encoded["queries"][q["id"]], scope(documents, q, plan, hard=False), q["institute"], q["split"])
        constrained = {row["id"]: dense[row["id"]] for row in candidates if row["id"] in dense}
        ranks = {"exact-only": {}, "offline-bm25": lexical, "dense": dense, "dense-with-constraints": constrained,
                 "weighted": combine(lexical, constrained, config["fusion"], "weighted"),
                 "rrf": combine(lexical, constrained, config["fusion"], "rrf"),
                 "rrf-without-expansion": combine(lexical_raw, constrained, config["fusion"], "rrf")}
        shortlist = order(ranks["rrf"])[:config["fusion"]["rerankDepth"]] if status in ("RANK", "RELATED_ONLY") else []
        for key in shortlist:
            pairs.append({"queryId": q["id"], "documentId": key, "query": q["text"], "text": passage(by_id[key])})
        if reranked is not None:
            recorded_scores = reranked["scores"].get(q["id"], {})
            ranks["rerank"] = {key: recorded_scores[key] for key in shortlist if key in recorded_scores}
        for name, scores in ranks.items():
            outcome = status
            if name == "dense":
                outcome = "RANK"  # Isolate the effect of dropping educational constraints, retaining ACL.
            elif outcome == "EXACT":
                scores = {row["id"]: (2 if row.get("start") is not None else 1) for row in candidates}
            ranked = order(scores)
            if name == "rerank" and outcome in ("RANK", "RELATED_ONLY"):
                # Rerank only the precommitted top cohort and keep the original tail in its own order.
                ranked += [key for key in order(ranks["rrf"]) if key not in scores]
            top = ranked[0] if ranked else None
            confidence = None
            if outcome in ("RANK", "RELATED_ONLY") and top:
                raw = scores.get(top) if name == "rerank" else constrained.get(top, dense.get(top))
                runner = (scores.get(ranked[1]) if name == "rerank" else constrained.get(ranked[1], dense.get(ranked[1]))) if len(ranked) > 1 else None
                if raw is not None:
                    confidence = {"strength": float(raw), "margin": float(raw - runner) if runner is not None else 1.0}
            variants[name].append(response(q, outcome, ranked, scores, by_id, (time.perf_counter() - start) * 1000, confidence))
    if reranked is not None and hashlib.sha256(pair_payload(pairs).encode()).hexdigest() != reranked["profile"]["inputSha256"]:
        raise ValueError("Reranker scores do not match the current authorized shortlist")
    stats = {"rows": len(index.entries), "float32Bytes": sum(entry.vector.nbytes for entry in index.entries.values()),
             "initialReconcileMs": update_ms, "unchangedReconcileMs": reuse_ms}
    return variants, pairs, stats


def pair_payload(pairs):
    return json.dumps({'pairs': pairs}, ensure_ascii=False) + '\n'


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--plans", required=True)
    parser.add_argument("--vectors", required=True)
    parser.add_argument("--reranker")
    parser.add_argument("--output", required=True)
    parser.add_argument("--pairs")
    args = parser.parse_args()
    config = load(DATA.parent / "experiment.json")
    encoded = load(args.vectors)
    rerank = load(args.reranker) if args.reranker else None
    variants, pairs, stats = bench(load(DATA / "corpus.json"), load(DATA / "queries.json"), load(args.plans), encoded, config, rerank)
    result = {"variants": variants, "index": stats, "profiles": {"encoder": encoded["profile"], "reranker": rerank["profile"] if rerank else None}}
    Path(args.output).write_text(json.dumps(result, ensure_ascii=False) + "\n")
    if args.pairs:
        Path(args.pairs).write_text(pair_payload(pairs))
    print(json.dumps(stats))


if __name__ == "__main__":
    main()
