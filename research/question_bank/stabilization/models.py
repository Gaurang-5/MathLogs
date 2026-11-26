"""Frozen before construction of final holdout. No file access to labels outside training/development."""
import re
from collections import Counter

import numpy as np
from scipy.sparse import csr_matrix, hstack
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.metrics import f1_score
from sklearn.multiclass import OneVsRestClassifier
from sklearn.preprocessing import StandardScaler

from benchmark import CHAPTER_LABELS, CONCEPTS, CONCEPT_BIN
from intelligence import CHAPTERS, analyze, expressions, normalize

DESCRIPTIONS = {
    "linear equations":"Recover one unknown satisfying a first-degree equality or balance, and verify its solution. रैखिक समीकरण हल करना।",
    "simultaneous equations":"Find the common solution of two constraints on two unknowns. दो चरों के युगपत समीकरण।",
    "factorization":"Write an expression as a product of factors or identify a common factor. गुणनखंड निकालना।",
    "quadratic equations":"Determine roots or properties of a second-degree equation. द्विघात समीकरण के मूल।",
    "area":"Measure the surface enclosed by a two-dimensional shape in square units. आकृति का क्षेत्रफल।",
    "perimeter":"Find or compare the total outer boundary or fence length of a plane shape. परिमाप और परिधि।",
    "mean":"Use a total and number of observations to find or reason about the arithmetic average. अंकगणितीय माध्य।",
    "median":"Order observations and identify central values. क्रमबद्ध आँकड़ों की माध्यिका।",
    "probability":"Quantify likelihood by reasoning with events, sample spaces or randomness. घटना की प्रायिकता।",
    "fractions":"Represent, compare or calculate parts of a whole using numerator and denominator. अंश हर भिन्न।",
    "percentages":"Measure, apply or reverse a change expressed per hundred. प्रतिशत वृद्धि छूट।",
    "ratio":"Compare quantities proportionally using a multiplicative relation. अनुपात और समानुपात।",
}
CHAPTER_DESCRIPTIONS = {key:" ".join(DESCRIPTIONS[v] for v in values) for key,values in CHAPTERS.items()}
PREREQ_DEPTH={"simultaneous equations":2,"quadratic equations":2,"factorization":1,"probability":1,"percentages":1,
              "fractions":0,"linear equations":1,"ratio":1,"mean":1,"median":1,"area":1,"perimeter":1}


def rows_for_encoder(texts):
    return [{"id":str(i),"text":t} for i,t in enumerate(texts)]


def features(text):
    normalized=normalize(text).lower()
    terms=normalized.split()
    tags=analyze(text)["concepts"]
    return [len(terms),len(normalized)/max(len(terms),1),len(tags),max([PREREQ_DEPTH[t] for t in tags]+[0]),
            len(expressions(text)),sum(normalized.count(op) for op in ("+","-","/","^","*","=")),
            len(re.findall(r"\d+(?:\.\d+)?",normalized)),len(re.findall(r"[=<>]",normalized)),
            int("^" in normalized),sum(normalized.count(v) for v in (" and "," then "," और "," फिर "," aur "," phir ")),
            int(any(v in normalized for v in (" prove","justify","reason","सिद्ध","कारण","kyun"))),
            int(any(v in normalized for v in ("construct","design","create","बनाइ","banao"))),
            int(any(v in normalized for v in ("claim","report","argument","दावा","दलील"))),
            int(any(v in normalized for v in ("choose","select","चुन","chuno")))]


def classifier(weighted=True):
    return LogisticRegression(C=4,solver="liblinear",class_weight="balanced" if weighted else None,random_state=51,max_iter=1000)


def top_label(matrix,labels):
    return np.asarray(labels)[np.argmax(matrix,axis=1)].tolist()


def margin(matrix):
    ordered=np.sort(matrix,axis=1)
    return ordered[:,-1]-ordered[:,-2]


def fit(train,dev,targets,vectors,descriptors):
    # Indices across views are positional after the caller assembles training/development/target lists.
    rows=train+dev+targets
    texts=[normalize(r["text"]) for r in rows]
    a,b=len(train),len(train)+len(dev)
    word=TfidfVectorizer(ngram_range=(1,2),sublinear_tf=True,token_pattern=r"(?u)\b\w+\b",lowercase=False)
    char=TfidfVectorizer(analyzer="char",ngram_range=(3,5),sublinear_tf=True,lowercase=False)
    matrices=[v.fit(texts[:a]).transform(texts) for v in (word,char)]
    lexical=hstack(matrices,format="csr")
    structural=np.asarray([features(t) for t in texts])
    scaled=StandardScaler().fit(structural[:a]).transform(structural)
    augmented=hstack((lexical,csr_matrix(scaled)),format="csr")
    y=CONCEPT_BIN.transform([r["concepts"] for r in train])
    dev_y=CONCEPT_BIN.transform([r["concepts"] for r in dev])
    def tags(x,weighted):
        return OneVsRestClassifier(classifier(weighted)).fit(x[:a],y).predict_proba(x)
    e5tag=tags(vectors,True)
    lex=tags(lexical,True)
    augmented_tag=tags(augmented,True)
    semantic=vectors@descriptors[:len(CONCEPTS)].T
    # Center scores within each question. Scale reflects relative rank, never a calibrated probability.
    definition=1/(1+np.exp(-20*(semantic-semantic.mean(axis=1,keepdims=True))))
    def heads(matrix,key):
        mdl=classifier().fit(matrix[:a],[r[key] for r in train])
        return mdl.predict_proba(matrix),mdl.classes_
    chapter_e5,chapter_classes=heads(vectors,"chapter")
    chapter_lex,_=heads(lexical,"chapter")
    chap_sim=vectors@descriptors[len(CONCEPTS):].T
    chap_sim=np.exp(15*(chap_sim-chap_sim.max(axis=1,keepdims=True)))
    chapter_mix=.55*chapter_e5+.30*chapter_lex+.15*(chap_sim/chap_sim.sum(axis=1,keepdims=True))
    chap_top=top_label(chapter_mix,chapter_classes)
    mix=.45*e5tag+.25*lex+.30*definition
    constrained=mix.copy()
    for i,chapter in enumerate(chap_top):
        for j,c in enumerate(CONCEPTS):
            if c not in CHAPTERS[chapter]:
                constrained[i,j]*=.65
    tag_scores={"lexicalUnweighted":tags(lexical,False),"lexicalWeighted":lex,"lexicalStructural":augmented_tag,
                "e5Weighted":e5tag,"definitionOnly":definition,"mixed":mix,"chapterConstrained":constrained}
    tag_predictions={}
    cutoffs={}
    for name,score in tag_scores.items():
        candidates=[(f1_score(dev_y,score[a:b]>=cut,average="macro",zero_division=0),cut) for cut in (.2,.3,.4,.5,.6)]
        value,cut=max(candidates)
        cutoffs[name]={"threshold":cut,"validationMacroF1":value}
        tag_predictions[name]=CONCEPT_BIN.inverse_transform(score[b:]>=cut)
    diff=[r["difficulty"] for r in train]
    lin=Ridge(alpha=2).fit(scaled[:a],diff)
    cumulative=np.array([classifier().fit(scaled[:a],np.array(diff)>k).predict_proba(scaled[b:])[:,1] for k in [1,2]])
    diff_pred={"trainingMedian":[int(np.median(diff))]*len(targets),"ridgeOrdinal":np.clip(np.floor(lin.predict(scaled[b:])+.5),1,3),
               "cumulativeLogit":1+(cumulative[0]>=.5).astype(int)+((cumulative[0]>=.5)&(cumulative[1]>=.5)).astype(int)}
    cog,cog_classes=heads(augmented,"cognitive")
    cognitive=top_label(cog[b:],cog_classes)
    chapters={"lexical":top_label(chapter_lex[b:],chapter_classes),"e5":top_label(chapter_e5[b:],chapter_classes),
              "mixedDefinitions":chap_top[b:],"marginAbstain":[v if m>=.1 else "Unknown" for v,m in zip(chap_top[b:],margin(chapter_mix[b:]))]}
    return {"concepts":tag_predictions,"primary":top_label(constrained[b:],CONCEPTS),"chapter":chapters,"cutoffs":cutoffs,
            "difficulty":diff_pred,"cognitive":{"lexicalStructural":cognitive,"marginAbstain":[v if m>=.1 else "Unknown" for v,m in zip(cognitive,margin(cog[b:]))]}}
