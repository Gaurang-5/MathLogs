"""Label-free encoder input and separately loaded evaluation targets."""
import csv
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent))
from benchmark import CHAPTER_LABELS, CONCEPTS
from models import CHAPTER_DESCRIPTIONS, DESCRIPTIONS, rows_for_encoder


def holdout():
    rows=[]
    for index,record in enumerate(csv.DictReader((HERE/"holdout.tsv").open(),delimiter="\t"),1):
        for lang in ("en","hi","hinglish"):
            rows.append({"id":f"new-{index:02}-{lang}","family":f"new-{index:02}","text":record[lang],"language":lang,
                         "chapter":record["chapter"],"concepts":record["assessed"].split(","),"primary":record["primary"],
                         "support":record["support"].split(",") if record["support"] else [],
                         "difficulty":int(record["difficulty"]),"cognitive":record["cognitive"]})
    return rows


def encoder_input():
    texts=[r["text"] for r in holdout()]+[DESCRIPTIONS[c] for c in CONCEPTS]+[CHAPTER_DESCRIPTIONS[c] for c in CHAPTER_LABELS]
    docs=rows_for_encoder(texts)
    return (json.dumps({"documents":docs,"queries":docs[:1]},ensure_ascii=False,indent=2)+"\n").encode()


if __name__=="__main__":
    Path(sys.argv[1]).write_bytes(encoder_input())
