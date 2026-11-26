"""Compare window layouts using only the bounds of the original teacher cues."""
from collections import defaultdict
from statistics import mean

from rank import scope, tokens


def windows(rows, strategy, width, overlap):
    if strategy == "markers":
        return [dict(row) for row in rows]
    if strategy == "concept-block":
        groups = [rows[:1], rows[1:]]
        return [{"text": " ".join(row["text"] for row in group), "start": group[0]["start"], "end": group[-1]["end"],
                 "marker": "concept" if len(group) > 1 else "chapter"} for group in groups if group]
    stream = [(word, index) for index, row in enumerate(rows) for word in row["text"].split()]
    output = []
    for offset in range(0, len(stream), width - overlap):
        part = stream[offset:offset + width]
        output.append({"text": " ".join(word for word, _ in part),
                       "start": rows[part[0][1]]["start"], "end": rows[part[-1][1]]["end"], "marker": "window"})
        if offset + width >= len(stream):
            break
    return output


def evaluate_temporal(documents, queries, plans, config):
    stats = defaultdict(list)
    for q in queries:
        if q["split"] != "test" or "segment" not in q:
            continue
        plan = plans[q["id"]]
        for name, overlap in [("fixed", 0), ("overlap", config["overlapWords"]), ("markers", 0), ("concept-block", 0)]:
            ranked = []
            for doc in scope(documents, q, plan):
                for chunk in windows(doc.get("cues", []), name, config["fixedWords"], overlap):
                    # Question markers are published teacher annotations. Fixed windows know only word overlap.
                    marker_score = int(bool(plan["explicit"].get("question")) and chunk["marker"] == "question")
                    lexical = len(set(tokens(chunk["text"])) & (set(plan["terms"]) | set(plan["expansionTerms"])))
                    ranked.append((marker_score, lexical, -chunk["start"], doc["id"], chunk))
            if not ranked:
                stats[name].append((False, None, 0.0, None))
                continue
            _, _, _, doc_id, top = max(ranked, key=lambda item: item[:4])
            gold = q["segment"]
            error = abs(top["start"] - gold["start"])
            overlap_seconds = max(0, min(top["end"], gold["end"]) - max(top["start"], gold["start"]))
            union_seconds = max(top["end"], gold["end"]) - min(top["start"], gold["start"])
            covered = overlap_seconds / (gold["end"] - gold["start"]) if doc_id == gold["resource"] else 0
            stats[name].append((doc_id == gold["resource"] and error <= 15, error, covered, overlap_seconds / union_seconds))
    return {name: {"queries": len(rows), "within15Seconds": mean(row[0] for row in rows),
                   "meanAbsoluteErrorSeconds": mean(row[1] for row in rows if row[1] is not None),
                   "meanGoldIntervalCoverage": mean(row[2] for row in rows),
                   "meanIntervalIoU": mean(row[3] for row in rows if row[3] is not None)}
            for name, rows in stats.items()}
