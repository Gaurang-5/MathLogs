"""Deterministic question suggestions. No database, model, network or arbitrary evaluation."""
import ast
import hashlib
import re
import unicodedata
from fractions import Fraction

CHAPTERS = {
    "Algebra": ["linear equations", "simultaneous equations", "factorization", "quadratic equations"],
    "Geometry": ["area", "perimeter"], "Statistics": ["mean", "median"],
    "Probability": ["probability"], "Arithmetic": ["fractions", "percentages", "ratio"],
}
ALIASES = {
    "linear equations": ["linear equation", "रैखिक", "raikhik", "solve for x", "हल कीजिए"],
    "simultaneous equations": ["simultaneous", "system of equations", "दो समीकरण", "दो चर", "elimination", "substitution method"],
    "factorization": ["factoris", "factoriz", "factor ", "factors", "गुणनखंड", "गुणनखण्ड", "gunankhand"],
    "quadratic equations": ["quadratic", "द्विघात", "dvighat", "x^2", "discriminant"],
    "area": ["area", "क्षेत्रफल", "kshetrafal", "square centimetres"],
    "perimeter": ["perimeter", "circumference", "परिमाप", "परिधि", "parimap", "boundary length"],
    "mean": ["mean", "average", "औसत", "माध्य ", "ausat"],
    "median": ["median", "माध्यिका", "मध्यिका", "madhyika", "middle value"],
    "probability": ["probability", "chance", "प्रायिकता", "संभावना", "sambhavna", "prayikta", "random"],
    "fractions": ["fraction", "भिन्न", "bhinn", "denominator", "हर "],
    "percentages": ["percent", "%", "प्रतिशत", "pratishat", "discount"],
    "ratio": ["ratio", "अनुपात", "anupat", "proportion"],
}
SUPERS = str.maketrans("⁰¹²³⁴⁵⁶⁷⁸⁹⁻", "0123456789-")
OPS = str.maketrans({"−":"-", "×":"*", "÷":"/", "⁄":"/", "≤":"<=", "≥":">=", "≠":"!=", "π":"pi", "∠":" angle "})
LATEX = {r"\times":"*",r"\cdot":"*",r"\div":"/",r"\leq":"<=",r"\geq":">=",r"\pi":"pi",r"\angle":" angle "}
VERSION = "question-rules-v1"


def normalize(text):
    if not isinstance(text, str) or not 0 < len(text) <= 4096:
        raise ValueError("Expected 1–4096 characters")
    value = re.sub(r"[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]+", lambda m:"^"+m[0].translate(SUPERS), text)
    value = unicodedata.normalize("NFC", value).translate(OPS)
    for glyph,replacement in {"½":"1/2","¼":"1/4","¾":"3/4","⅓":"1/3","⅔":"2/3"}.items():
        value = re.sub(r"(?<=\d)" + glyph, " " + replacement, value).replace(glyph, replacement)
    value = "".join(str(unicodedata.decimal(c)) if c.isdecimal() else c for c in value)
    for src, target in LATEX.items():
        value = value.replace(src, target)
    value = re.sub(r"\\frac\s*\{([+-]?\d{1,8})\}\s*\{(\d{1,8})\}", r"\1/\2", value)
    value = re.sub(r"\\sqrt\{([\w.]+)\}|√\s*([\w.]+)", lambda m:"sqrt("+(m[1] or m[2])+")", value)
    value = re.sub(r"\^\{([+-]?\d+)\}", r"^\1", value)
    return " ".join(value.replace("$","").split())


def expressions(text):
    value = normalize(text)
    # Extract bounded algebraic runs. These signatures are hints for pair review only.
    parts = re.findall(r"(?<!\w)(?:[0-9xyzab]+(?:\.\d+)?)(?:\s*[+*/^=:-]\s*[+-]?[0-9xyzab]+(?:\.\d+)?)+(?!\w)", value)
    return tuple(re.sub(r"\s+", "", part) for part in parts)


def polynomial(text):
    """Canonical coefficients of one bounded univariate polynomial over Q, constant through x^4."""
    if not isinstance(text,str) or len(text)>96 or not re.fullmatch(r"[0-9x+*/^(). -]+",text):
        raise ValueError("Unsupported expression")
    if "**" in text or "//" in text or text.count("(")>6 or re.search(r"\d{6}",text):
        raise ValueError("Expression limit")
    try:
        tree=ast.parse(re.sub(r"(?<=\d)x","*x",text.strip()).replace("^","**"),mode="eval")
    except (SyntaxError, RecursionError) as error:
        raise ValueError("Invalid expression") from error
    if len(list(ast.walk(tree)))>40:
        raise ValueError("Expression limit")
    def multiply(a,b):
        if len(a)+len(b)>6:
            raise ValueError("Degree limit")
        out=[Fraction(0)]*(len(a)+len(b)-1)
        for i,v in enumerate(a):
            for j,w in enumerate(b):
                out[i+j]+=v*w
        return out
    def walk(n):
        if isinstance(n,ast.Constant) and type(n.value) is int and n.value<=99999:
            return [Fraction(n.value)]
        if isinstance(n,ast.Name) and n.id=="x":
            return [Fraction(0),Fraction(1)]
        if isinstance(n,ast.UnaryOp) and isinstance(n.op,(ast.USub,ast.UAdd)):
            return [(-v if isinstance(n.op,ast.USub) else v) for v in walk(n.operand)]
        if not isinstance(n,ast.BinOp):
            raise ValueError("Unsupported operation")
        a,b=walk(n.left),walk(n.right)
        if isinstance(n.op,ast.Pow):
            if len(b)!=1 or b[0].denominator!=1 or not 0<=b[0]<=4:
                raise ValueError("Exponent limit")
            out=[Fraction(1)]
            for _ in range(int(b[0])):
                out=multiply(out,a)
        elif isinstance(n.op,ast.Mult):
            out=multiply(a,b)
        elif isinstance(n.op,ast.Div) and len(b)==1 and b[0]:
            out=[v/b[0] for v in a]
        elif isinstance(n.op,(ast.Add,ast.Sub)):
            out=[(a[i] if i<len(a) else 0)+(1 if isinstance(n.op,ast.Add) else -1)*(b[i] if i<len(b) else 0) for i in range(max(len(a),len(b)))]
        else:
            raise ValueError("Unsupported operation")
        if any(max(v.numerator.bit_length(),v.denominator.bit_length())>128 for v in out):
            raise ValueError("Coefficient limit")
        return out
    result=walk(tree.body)
    while len(result)>1 and not result[-1]:
        result.pop()
    return tuple(map(str,result))


def analyze(text):
    s=normalize(text).casefold()
    concepts=[label for label,words in ALIASES.items() if any(word in s for word in words)]
    if re.search(r"\b\d+/\d+\b",s) and "fractions" not in concepts:
        concepts.append("fractions")
    if re.search(r"\d*x\s*[+-]\s*\d+\s*=",s) and not any("equations" in c for c in concepts):
        concepts.append("linear equations")
    chapters={k:sum(c in values for c in concepts) for k,values in CHAPTERS.items()}
    leaders=[k for k,v in chapters.items() if v and v==max(chapters.values())]
    marks=re.search(r"(?<!\d)(\d{1,2})\s*(?:marks?\b|अंक)",s)
    mcq=bool(re.search(r"\bmcq\b|\ba\).*\bb\)|बहुविकल्पी|choose (?:one|the correct)",s))
    reasoning=bool(re.search(r"justify|because|explain|समझाइ|कारण|kyun|reason",s))
    alternatives=bool(re.search(r"claim|strategy|method|argument|दावा|तरीक|विधि|दलील",s))
    construction=bool(re.search(r"construct|design|create|बना[इओ]|रचना",s))
    constraints=bool(re.search(r"such that|satisf|constraint|so that|जिस|शर्त|जिसका",s))
    if construction and constraints: cognitive="Create"
    elif alternatives and reasoning: cognitive="Evaluate"
    elif re.search(r"compare|difference between|त्रुटि|गलती|error|mistake|तुलना",s) and (concepts or alternatives): cognitive="Analyze"
    elif reasoning and not expressions(s): cognitive="Understand"
    elif re.search(r"define|definition|name the|परिभाषा|परिभाषित|सूत्र लिख",s) and not expressions(s): cognitive="Remember"
    else: cognitive="Apply" if concepts or expressions(s) else "Unknown"
    steps=1+int(len(concepts)>1)+int(bool(re.search(r"then|and hence|फिर|इसके बाद|phir",s)))+int(cognitive in {"Analyze","Evaluate","Create"})
    curriculum={}
    for field, pattern in {"chapter":r"(?:chapter|अध्याय)\s*(\d+)","exercise":r"(?:exercise|\bex\.?|अभ्यास)\s*(\d+(?:\.\d+)*)","question":r"(?:question|\bq\.?|प्रश्न)\s*(\d+)"} .items():
        found=re.search(pattern,s)
        if found: curriculum[field]=found[1]
    return dict(subject="Mathematics" if concepts or expressions(s) else "Unknown",chapter=leaders[0] if len(leaders)==1 else "Unknown",
                concepts=concepts,type="MCQ" if mcq else "constructed response",marks=int(marks[1]) if marks else None,
                difficulty=min(3,steps),cognitive=cognitive,curriculum=curriculum,method=VERSION,
                normalized_hash=hashlib.sha256(s.encode()).hexdigest(),score_semantics="uncalibrated rule suggestion")
