"""Build explicit embedding records for each independently authorized source unit."""
import argparse
import hashlib
import json
from collections import Counter
from pathlib import Path

from dataset import DATA, eligible
from rank import load, passage


def records(doc):
    if not eligible(doc, doc["reader"]):
        return []
    digest = hashlib.sha256(json.dumps(doc, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    origin = {"resourceId": doc["id"], "revision": digest, "institute": doc["institute"],
              "split": doc["split"], "provenance": doc["source"], "published": doc["published"]}
    origin["context"] = doc["context"]

    def unit(kind, suffix, text, **evidence):
        return dict(origin, id=doc["id"] + ":" + suffix, unit=kind, text=text, **evidence)

    result = [unit("document", "document", passage(doc))]
    if doc.get("page") is not None:
        result.append(unit("page", f"page-{doc['page']}", doc["text"], page=doc["page"]))
    for number, cue in enumerate(doc.get("cues", [])):
        result.append(unit("transcript-segment", f"segment-{number}", cue["text"], start=cue["start"], end=cue["end"]))
    if doc["question"]:
        result.append(unit("question", "question", f"{doc['title']}. {doc['text']}",
                           chapter=doc["chapter"], exercise=doc["exercise"], question=doc["question"]))
    if doc["concept"]:
        result.append(unit("concept", "concept", f"{doc['subject']} · {doc['concept']}"))
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--model-input", type=Path, required=True)
    args = parser.parse_args()
    docs, queries = load(DATA / "corpus.json"), load(DATA / "queries.json")
    units = [unit for doc in docs for unit in records(doc)]
    items = {"documents": [{"id": unit["id"], "text": unit["text"]} for unit in units],
             "queries": [{"id": queries[0]["id"], "text": queries[0]["text"]}]}
    args.manifest.write_text(json.dumps(units, ensure_ascii=False) + "\n")
    args.model_input.write_text(json.dumps(items, ensure_ascii=False) + "\n")
    print(json.dumps({"unitCounts": dict(Counter(unit["unit"] for unit in units)), "count": len(units)}))


if __name__ == "__main__":
    main()
