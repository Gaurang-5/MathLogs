"""Generate original task families with controlled renderings and numeric siblings."""
import argparse
import csv
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def questions():
    rows = []
    with (ROOT / "families.tsv").open() as stream:
        for index, family in enumerate(csv.DictReader(stream, delimiter="\t"), 1):
            for variant, n in enumerate((3, 4, 5)):
                slots = dict(n=n, m=n+1, odd=2*n+1, twice=2*n, four=4*n, five=5*n, sq=n*n,
                             ten=10*n, hundred=100*n, poly=("triangle","square","pentagon")[variant],
                             polyhi=("त्रिभुज","चतुर्भुज","पंचभुज")[variant])
                for rendering in ("en","hi","hinglish","paraphrase"):
                    rows.append({
                        "id": f"synthetic-{index:02}-{variant}-{rendering}", "family": f"task-{index:02}",
                        "equivalence": f"{index:02}-{variant}", "split":family["split"],
                        "language":"en" if rendering=="paraphrase" else rendering, "rendering":rendering,
                        "text": family[rendering].format(**slots), "subject":"Mathematics",
                        "chapter":family["chapter"], "concepts":family["concepts"].split(","),
                        "cognitive":family["cognitive"], "difficulty":int(family["difficulty"]),
                        "type":"choice" if index==26 else family["type"],
                    })
    assert len(set(r["text"] for r in rows)) == len(rows)
    assert all(len({r["split"] for r in rows if r["family"] == f}) == 1 for f in set(r["family"] for r in rows))
    return rows


def encoder_bytes(rows):
    # Equal prefixes on both sides suit this symmetric similarity experiment.
    docs = [{"id":r["id"],"text":r["text"]} for r in rows]
    return (json.dumps({"documents":docs,"queries":docs[:1]}, ensure_ascii=False, indent=2)+"\n").encode()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--encoder-input",type=Path)
    parser.add_argument("--questions",type=Path)
    args = parser.parse_args()
    rows = questions()
    if args.encoder_input:
        args.encoder_input.write_bytes(encoder_bytes(rows))
    if args.questions:
        args.questions.write_text(json.dumps(rows, ensure_ascii=False, indent=2)+"\n")
    print(f"{len(rows)} unique prompts in {len(set(r['family'] for r in rows))} task families")
