"""Evaluate locked synthetic extensions and confirm Phase 5 reproduction."""
import argparse
from collections import Counter
import hashlib
import json
import platform
import resource
import time
from pathlib import Path

import numpy as np
from sklearn.metrics import accuracy_score,classification_report,cohen_kappa_score,confusion_matrix,f1_score,mean_absolute_error

from holdout import HERE, encoder_input, holdout
from benchmark import CHAPTER_LABELS, COGNITIVE, CONCEPT_BIN, CONCEPTS, classification, family_interval, train_heads
from fixtures import encoder_bytes,questions
from intelligence import analyze, normalize
from models import fit


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify_freeze():
    for line in (HERE/"model-freeze.sha256").read_text().splitlines():
        expected,filename=line.split()
        assert sha(HERE/filename)==expected


def original_comparison(supplied,reproduced):
    orig=json.loads(supplied.read_text())
    rep=json.loads(reproduced.read_text())
    # Runtime measurements and downstream suite results are measured separately.
    equal={}
    for k in ("dataset","familiesSHA256","protocolSHA256","rowsSHA256","classification","surfaceEquivalenceControls","unclearControls","surfaceExactHashControl"):
        equal[k]=orig[k]==rep[k]
    equal["duplicateMetrics"]=all({k:v for k,v in block.items() if k!="rankingOnlyLatency"}==
        {k:v for k,v in rep["duplicateMetrics"][name].items() if k!="rankingOnlyLatency"} for name,block in orig["duplicateMetrics"].items())
    equal["pairPopulation"]=all({k:v for k,v in block.items() if k!="scoreSeconds"}==
        {k:v for k,v in rep["pairPopulation"][name].items() if k!="scoreSeconds"} for name,block in orig["pairPopulation"].items())
    assert all(equal.values()),equal
    return {"originalSHA256":sha(supplied),"equal":equal,"classificationSystems":list(rep["classification"]),
            "similaritySystems":list(rep["duplicateMetrics"]),"originalThresholds":json.loads((HERE.parent/"protocol.json").read_text())["thresholds"]}


def verify_split(original,new):
    signatures={}
    output={}
    for name,rows in [(s,[r for r in original if r["split"]==s]) for s in ("train","validation","test")]+[("new",new)]:
        signature={normalize(r["text"]) for r in rows}
        assert all(not(signature&previous) for previous in signatures.values())
        signatures[name]=signature
        def count(key):
            return dict(Counter(r[key] for r in rows))
        output[name]={"n":len(rows),"families":len({r["family"] for r in rows}),"chapter":count("chapter"),"language":count("language"),
                      "cognitive":count("cognitive"),"difficulty":count("difficulty"),
                      "concepts":dict(Counter(c for r in rows for c in r["concepts"]))}
    return output


def compare(test,result):
    y=CONCEPT_BIN.transform([r["concepts"] for r in test])
    chapter_gold=[r["chapter"] for r in test]
    cog_gold=[r["cognitive"] for r in test]
    def label_metrics(gold,pred,labels):
        mask=np.array([p!="Unknown" for p in pred])
        return {"accuracy":accuracy_score(gold,pred),"macroF1":f1_score(gold,pred,average="macro",labels=labels,zero_division=0),
                "coverage":float(np.mean(mask)),"acceptedAccuracy":accuracy_score(np.asarray(gold)[mask],np.asarray(pred)[mask]) if mask.any() else None}
    chapter={k:label_metrics(chapter_gold,p,CHAPTER_LABELS) for k,p in result["chapter"].items()}
    for k,p in result["chapter"].items():
        chapter[k]["accuracyFamilyBootstrap95"]=family_interval([int(a==b) for a,b in zip(chapter_gold,p)],test)
    cognitive={k:label_metrics(cog_gold,p,COGNITIVE) for k,p in result["cognitive"].items()}
    gold_diff=[r["difficulty"] for r in test]
    diff={k:{"mae":mean_absolute_error(gold_diff,p),"quadraticKappa":cohen_kappa_score(gold_diff,p,weights="quadratic",labels=[1,2,3]),
             "confusion":confusion_matrix(gold_diff,p,labels=[1,2,3]).tolist()} for k,p in result["difficulty"].items()}
    concepts={}
    for k,pred in result["concepts"].items():
        p=CONCEPT_BIN.transform(pred)
        correct=(p==y).all(axis=1)
        mask=p.any(axis=1)
        by_language={}
        for language in ("en","hi","hinglish"):
            indices=np.array([r["language"]==language for r in test])
            by_language[language]={"conceptMacroF1":f1_score(y[indices],p[indices],average="macro",zero_division=0),
                                   "microF1":f1_score(y[indices],p[indices],average="micro",zero_division=0),
                                   "chapterE5Accuracy":accuracy_score(np.array(chapter_gold)[indices],np.array(result["chapter"]["e5"])[indices])}
        concepts[k]={"macroF1":f1_score(y,p,average="macro",zero_division=0),"microF1":f1_score(y,p,average="micro",zero_division=0),
                     "perClass":classification_report(y,p,target_names=CONCEPTS,output_dict=True,zero_division=0),
                     "coverage":float(np.mean(mask)),"exactSetAccuracy":float(correct.mean()),"editsAtLeastOne":int(sum(~correct)),
                     "acceptedExactSetAccuracy":float(correct[mask].mean()) if mask.any() else None,"byLanguage":by_language,
                     "missesPerTag":dict(zip(CONCEPTS,((y==1)&(p==0)).sum(axis=0).tolist()))}
    return {"chapter":chapter,"concepts":concepts,"difficulty":diff,"cognitive":cognitive,"thresholds":result["cutoffs"],
            "primaryAccuracy":accuracy_score([r.get("primary",r["concepts"][0]) for r in test],result["primary"])}


def run(args):
    verify_freeze()
    original=questions()
    new=holdout()
    preserved=json.loads(args.vectors.read_text())
    fresh=json.loads(args.holdout_vectors.read_text())
    assert preserved["profile"]["inputSha256"]==hashlib.sha256(encoder_bytes(original)).hexdigest()
    assert fresh["profile"]["inputSha256"]==hashlib.sha256(encoder_input()).hexdigest()
    x={r["id"]:preserved["documents"][r["id"]] for r in original}
    x.update({r["id"]:fresh["documents"][str(i)] for i,r in enumerate(new)})
    definitions=np.array([fresh["documents"][str(i+len(new))] for i in range(len(CONCEPTS)+len(CHAPTER_LABELS))])
    train=[r for r in original if r["split"]=="train"]; dev=[r for r in original if r["split"]=="validation"]
    regression=[r for r in original if r["split"]=="test"]
    scores={}
    for name,target in [("regression",regression),("newHoldout",new)]:
        vectors=np.array([x[r["id"]] for r in train+dev+target],dtype=np.float32)
        start=time.perf_counter()
        # Only text reaches model development for final holdout and regression cases.
        locked=fit(train,dev,[{"text":r["text"]} for r in target],vectors,definitions)
        elapsed=time.perf_counter()-start
        heads=train_heads(vectors[:len(train)],train,vectors[-len(target):],target)
        rules=[]
        latency=[]
        for r in target:
            start=time.perf_counter();rules.append(analyze(r["text"]));latency.append(1000*(time.perf_counter()-start))
        scores[name]={"newMethods":compare(target,locked),"originalRules":classification(target,rules),
                      "originalE5":classification(target,heads),"fitAndScoreSeconds":elapsed,
                      "ruleLatencyMs":{"p50":float(np.median(latency)),"p95":float(np.percentile(latency,95))}}
    return {"originalReproduction":original_comparison(args.original,args.reproduced),"datasetAudit":verify_split(original,new),
            "holdoutSHA256":sha(HERE/"holdout.tsv"),"modelSHA256":sha(HERE/"models.py"),"protocolSHA256":sha(HERE/"protocol.json"),
            "scores":scores,"encoderProfile":fresh["profile"],"host":platform.platform(),"processRSSHighWaterBytes":resource.getrusage(resource.RUSAGE_SELF).ru_maxrss*(1 if platform.system()=="Darwin" else 1024),
            "teacherAnnotations":0,"externalInferenceCalls":0,"externalAPICharges":0}


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    for name in ("vectors","holdout-vectors","original","reproduced","output"):
        parser.add_argument("--"+name,type=Path,required=True)
    args=parser.parse_args()
    args.output.write_text(json.dumps(run(args),ensure_ascii=False,sort_keys=True,allow_nan=False,indent=2)+"\n")
