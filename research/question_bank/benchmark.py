"""Score the frozen synthetic fixture protocol. No application, database or network clients."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import platform
import re
import resource
from statistics import mean
import time
import warnings

import numpy as np
from scipy.sparse import hstack
from sklearn import __version__ as sklearn_version
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (accuracy_score, average_precision_score, classification_report, cohen_kappa_score,
                             confusion_matrix, f1_score, mean_absolute_error, precision_recall_curve)
from sklearn.multiclass import OneVsRestClassifier
from sklearn.preprocessing import MultiLabelBinarizer
from sklearn.svm import LinearSVC

from fixtures import ROOT, encoder_bytes, questions
from intelligence import CHAPTERS, analyze, expressions, normalize

COGNITIVE = ["Remember","Understand","Apply","Analyze","Evaluate","Create"]
CONCEPTS = sorted({c for concepts in CHAPTERS.values() for c in concepts})
CHAPTER_LABELS = sorted(CHAPTERS)
CONCEPT_BIN = MultiLabelBinarizer(classes=CONCEPTS).fit([[]])


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def class_scores(actual, pred, labels):
    return {"accuracy":accuracy_score(actual,pred),
            "macroF1":f1_score(actual,pred,labels=labels,average="macro",zero_division=0),
            "microF1":f1_score(actual,pred,labels=labels,average="micro",zero_division=0),
            "perClass":classification_report(actual,pred,labels=labels,output_dict=True,zero_division=0)}


def family_interval(flags, rows):
    families = sorted({row["family"] for row in rows})
    rates = [mean(v for v,r in zip(flags,rows) if r["family"]==f) for f in families]
    samples = np.random.default_rng(51).choice(rates,(2000,len(rates)),replace=True).mean(axis=1)
    return np.quantile(samples,[.025,.975]).tolist()


def classification(rows, predicted):
    gold = lambda key: [r[key] for r in rows]
    pred = lambda key: [r[key] for r in predicted]
    chapter = class_scores(gold("chapter"),pred("chapter"),CHAPTER_LABELS)
    chapter["accuracyFamilyBootstrap95"] = family_interval([int(a==b) for a,b in zip(gold("chapter"),pred("chapter"))],rows)
    cognitive = class_scores(gold("cognitive"),pred("cognitive"),COGNITIVE)
    cognitive["confusionLabels"] = COGNITIVE+["Unknown"]
    cognitive["confusion"] = confusion_matrix(gold("cognitive"),pred("cognitive"),labels=cognitive["confusionLabels"]).tolist()
    y = CONCEPT_BIN.transform(gold("concepts"))
    p = CONCEPT_BIN.transform(pred("concepts"))
    concepts = {"exactSetAccuracy":accuracy_score(y,p), "macroF1":f1_score(y,p,average="macro",zero_division=0),
                "microF1":f1_score(y,p,average="micro",zero_division=0),
                "perClass":classification_report(y,p,target_names=CONCEPTS,output_dict=True,zero_division=0)}
    difficulty = {"mae":mean_absolute_error(gold("difficulty"),pred("difficulty")),
                  "quadraticWeightedKappa":cohen_kappa_score(gold("difficulty"),pred("difficulty"),weights="quadratic",labels=[1,2,3]),
                  "confusionLabels":[1,2,3],"confusion":confusion_matrix(gold("difficulty"),pred("difficulty"),labels=[1,2,3]).tolist()}
    per_language = {}
    for language in ("en","hi","hinglish"):
        subset = [i for i,row in enumerate(rows) if row["language"]==language]
        per_language[language] = {"n":len(subset),"chapterAccuracy":accuracy_score(np.array(gold("chapter"))[subset],np.array(pred("chapter"))[subset]),
                                  "conceptMicroF1":f1_score(y[subset],p[subset],average="micro",zero_division=0)}
    return {"chapter":chapter,"concepts":concepts,"cognitive":cognitive,"difficulty":difficulty,"languages":per_language}


def train_heads(x,rows,trial,eval_rows,svm=False):
    def head():
        if svm:
            return LinearSVC(C=1,class_weight="balanced",dual=True,random_state=51,max_iter=5000)
        return LogisticRegression(C=4,class_weight="balanced",solver="liblinear",random_state=51,max_iter=1000)
    output = [{} for _ in eval_rows]
    for key in ("chapter","cognitive","difficulty","concepts"):
        values = [r[key] for r in rows]
        if key=="concepts":
            model = OneVsRestClassifier(head()).fit(x,CONCEPT_BIN.transform(values))
            result = CONCEPT_BIN.inverse_transform(model.predict(trial))
        else:
            result = head().fit(x,values).predict(trial)
        for row,value in zip(output,result):
            row[key] = value
    return output


def percentiles(values):
    return dict(zip(("p50Ms","p95Ms"),np.percentile(values,[50,95]).tolist()))


def transform_text(train,all_text,analyzer,normalized):
    # Input strings only. The scorer never indexes chapter labels, render IDs, splits or gold concepts.
    vect = TfidfVectorizer(analyzer=analyzer,ngram_range=(3,5) if analyzer=="char" else (1,2),sublinear_tf=True,
                           lowercase=False, token_pattern=r"(?u)\b\w+\b" if analyzer=="word" else None)
    strings = [normalize(t) for t in all_text] if normalized else all_text
    start = time.perf_counter()
    vect.fit([strings[i] for i in train])
    matrix = vect.transform(strings).tocsr()
    elapsed = time.perf_counter()-start
    return matrix, {"fitAndTransformSeconds":elapsed,"rowsPerSecond":len(strings)/elapsed,"features":matrix.shape[1],
                    "csrBytes":matrix.data.nbytes+matrix.indices.nbytes+matrix.indptr.nbytes}


def pair_matrices(rows,word,char,vectors):
    size = len(rows)
    scores = {"wordCosine":(word@word.T).toarray(),"charCosine":(char@char.T).toarray(),"e5":np.clip(vectors@vectors.T,-1,1)}
    scores.update({key:np.zeros((size,size)) for key in ("normalizedExact","sha256","tokenJaccard","expressionJaccard","numberAgreement")})
    texts = [normalize(r["text"]) for r in rows]
    tokens = [set(re.findall(r"[\w\u0900-\u097f]+|[+*/=^%-]",t)) for t in texts]
    expr = [set(expressions(t)) for t in texts]
    hashes = [sha256(t.encode()).digest() for t in texts]
    numbers = [Counter(re.findall(r"\d+(?:\.\d+)?",t)) for t in texts]
    gold,relations = [],[]
    for i,j in zip(*np.triu_indices(size,1)):
        a,b = rows[i],rows[j]
        same = a["equivalence"]==b["equivalence"]
        if same:
            kind = "paraphrase" if a["language"]==b["language"] else "translation"
        elif a["family"]==b["family"]:
            kind = "numericalOrShapeVariant"
        elif set(a["concepts"])&set(b["concepts"]):
            kind = "relatedDistinctTask"
        else:
            kind = "unrelated"
        gold.append(same)
        relations.append(kind)
        for name,value in (("normalizedExact",texts[i]==texts[j]),("sha256",hashes[i]==hashes[j]),
                           ("tokenJaccard",len(tokens[i]&tokens[j])/max(1,len(tokens[i]|tokens[j]))),
                           ("expressionJaccard",len(expr[i]&expr[j])/max(1,len(expr[i]|expr[j]))),
                           ("numberAgreement",bool(numbers[i]) and numbers[i]==numbers[j])):
            scores[name][i,j] = scores[name][j,i] = value
    scores["lexical"] = .6*scores["charCosine"]+.4*scores["wordCosine"]
    scores["semanticLexical"] = .6*scores["e5"]+.4*scores["lexical"]
    scores["hybridMath"] = .8*scores["semanticLexical"]+.05*scores["expressionJaccard"]+.15*scores["numberAgreement"]
    return scores,np.array(gold),np.array(relations)


def choose_threshold(y,values,hard):
    # Equal-score ties remain whole; include a reject-all threshold.
    order = np.argsort(-values,kind="stable")
    sorted_values = values[order]
    ends = np.flatnonzero(np.r_[sorted_values[:-1]!=sorted_values[1:],True])
    tp = np.cumsum(y[order])[ends]
    precision = tp/(ends+1)
    recall = tp/sum(y)
    hard_fpr = np.cumsum(hard[order])[ends]/sum(hard)
    f1 = 2*precision*recall/(precision+recall+1e-12)
    targets=json.loads((ROOT/"protocol.json").read_text())["thresholds"]
    eligible = np.flatnonzero((precision>=targets["duplicate_precision"])&(hard_fpr<=targets["hard_negative_fpr_max"])&(tp>0))
    if len(eligible):
        best = eligible[np.argmax(f1[eligible])]
        return float(sorted_values[ends[best]]),"best validation F1 meeting precision and hard-negative limits"
    return float(sorted_values[ends[np.argmax(f1)]]),"best validation F1; no nonempty threshold met precision and hard-negative limits"


def duplicates(rows,matrices,y,relation,thresholds=None):
    i,j = np.triu_indices(len(rows),1)
    hard = relation=="numericalOrShapeVariant"
    fitted = {}
    metrics = {}
    for name,matrix in matrices.items():
        if name=="numberAgreement":
            continue
        values = matrix[i,j]
        if thresholds is None:
            fitted[name]=(1.0,"exact equality") if name in ("normalizedExact","sha256") else choose_threshold(y,values,hard)
            continue
        cutoff,reason = thresholds[name]
        hits = values>=cutoff
        tp,fp = int(sum(hits&y)),int(sum(hits&~y))
        p,r = tp/max(1,tp+fp),tp/sum(y)
        precision,recall,_=precision_recall_curve(y,values)
        # A compact sampled upper envelope and the pairwise AP expose performance across thresholds.
        curve=[{"minRecall":float(target),"precision":float(max(precision[recall>=target],default=0))}
               for target in np.linspace(0,1,21)]
        krec=[]
        tms=[]
        for row_index,row in enumerate(rows):
            start=time.perf_counter()
            candidates = [(matrix[row_index,k],rows[k]["id"],k) for k in range(len(rows)) if k!=row_index]
            top = sorted(candidates,key=lambda v:(-v[0],v[1]))[:5]
            tms.append(1000*(time.perf_counter()-start))
            truth={k for k,s in enumerate(rows) if k!=row_index and s["equivalence"]==row["equivalence"]}
            krec.append(len(truth&{k for _,_,k in top})/len(truth))
        metrics[name]={"threshold":cutoff,"selection":reason,"tp":tp,"fp":fp,"fn":int(sum(y))-tp,"precision":p,"recall":r,
                       "f1":2*p*r/max(1e-12,p+r),"hardNegativeFPR":float(np.mean(hits[hard])),
                       "averagePrecision":average_precision_score(y,values),"prEnvelope":curve,"candidateRecallAt5":mean(krec),
                       "rankingOnlyLatency":percentiles(tms),"acceptanceByRelation":{
                           k:float(np.mean(hits[relation==k])) for k in set(relation)}}
    return fitted if thresholds is None else metrics


def run(args):
    rows=questions()
    text=[r["text"] for r in rows]
    split={s:[i for i,r in enumerate(rows) if r["split"]==s] for s in ("train","validation","test")}
    train=split["train"]
    test=split["test"]
    vectors=json.loads(args.vectors.read_text())
    assert vectors["profile"]["inputSha256"]==sha256(encoder_bytes(rows)).hexdigest()
    emb=np.array([vectors["documents"][r["id"]] for r in rows],dtype=np.float32)
    assert emb.shape==(len(rows),384)
    raw,raw_perf=transform_text(train,text,"word",False)
    word,word_perf=transform_text(train,text,"word",True)
    char,char_perf=transform_text(train,text,"char",True)
    both=hstack((word,char),format="csr")
    test_rows=[rows[i] for i in test]
    labels=[rows[i] for i in train]
    rules=[]
    times=[]
    for i in test:
        start=time.perf_counter()
        rules.append(analyze(text[i]))
        times.append((time.perf_counter()-start)*1000)
    systems={"rules":classification(test_rows,rules)}
    for name,matrix,svm in (("wordRawLogistic",raw,False),("wordNormalizedLogistic",word,False),
                            ("charLogistic",char,False),("wordCharLogistic",both,False),("wordCharSVM",both,True),
                            ("frozenE5Logistic",emb,False)):
        output=train_heads(matrix[train],labels,matrix[test],test_rows,svm)
        systems[name]=classification(test_rows,output)
    thresholds=None
    perf={}
    for name in ("validation","test"):
        ix=split[name]; sample=[rows[i] for i in ix]
        start=time.perf_counter()
        matrices,truth,relation=pair_matrices(sample,word[ix],char[ix],emb[ix])
        perf[name]={"nQuestions":len(ix),"pairs":len(truth),"scoreSeconds":time.perf_counter()-start,
                    "pairCounts":dict(Counter(relation))}
        if name=="validation":
            thresholds=duplicates(sample,matrices,truth,relation)
        else:
            pair_scores=duplicates(sample,matrices,truth,relation,thresholds)
    # Fixed standalone ambiguity and math-equivalence probes, excluded from fitted data.
    unclear=["Find the requested value from the missing diagram.","ऊपर दिए गए चित्र से उत्तर दीजिए।","Pehle wala result use karo."]
    probes=[{"text":v,"suggestedConcepts":analyze(v)["concepts"],"suggestedChapter":analyze(v)["chapter"]} for v in unclear]
    controls=[("x² − 4","x^{2} - 4"),("₹ 10","₹   10"),("1⁄2","1/2"),("२ × ३","2 * 3"),("4 ÷ 2","4 / 2")]
    extra=[{"left":a,"right":b,"sameNormalized":normalize(a)==normalize(b),"sameHash":sha256(normalize(a).encode()).digest()==sha256(normalize(b).encode()).digest()} for a,b in controls]
    evidence={
        "version":"phase5-synthetic-v1","protocolSHA256":digest(ROOT/"protocol.json"),"familiesSHA256":digest(ROOT/"families.tsv"),
        "rowsSHA256":sha256(json.dumps(rows,sort_keys=True,ensure_ascii=False).encode()).hexdigest(),
        "dataset":{"uniqueQuestions":len(rows),"authoredStructures":len({r["family"] for r in rows}),
                   "splits":{s:{"rows":len(ix),"families":len({rows[i]["family"] for i in ix})} for s,ix in split.items()}},
        "classification":systems,"duplicateMetrics":pair_scores,"pairPopulation":perf,"unclearControls":probes,
        "surfaceEquivalenceControls":extra,"surfaceExactHashControl":all(sha256(t.encode()).digest()==sha256(t.encode()).digest() for t in text),
        "system":{"ruleLatency":percentiles(times),"rawWordIndex":raw_perf,"normalizedWordIndex":word_perf,"normalizedCharIndex":char_perf,
                  "encoder":vectors["profile"],"classifierProcessPeakRSSBytes":resource.getrusage(resource.RUSAGE_SELF).ru_maxrss*(1 if platform.system()=="Darwin" else 1024),
                  "fixtureSerializedBytes":len(json.dumps(rows,ensure_ascii=False).encode()),"e5Float32IndexBytes":emb.nbytes,
                  "platform":platform.platform(),"python":platform.python_version(),"numpy":np.__version__,"scikitLearn":sklearn_version},
        "externalInferenceCalls":0,"externalAPICharges":0,"scoreBasis":"Authored synthetic objectives and equivalence groups. No independent human judgments or student outcomes.",
    }
    return evidence


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--vectors",required=True,type=Path)
    parser.add_argument("--output",required=True,type=Path)
    args=parser.parse_args()
    args.output.write_text(json.dumps(run(args),ensure_ascii=False,indent=2,sort_keys=True,allow_nan=False)+"\n")
