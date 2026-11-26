"""Build the small, immutable, answer-free fixture used by the local picker."""
import hashlib
import json
from pathlib import Path
from intelligence import analyze, normalize, CHAPTERS

ROWS = [
    ("tiles","A rectangle is 7 cm wide and 9 cm long. Find its area.","2.1","measure surfaces","practice"),
    ("tiles-format","A rectangle is 7 cm wide and 9 cm long.  Find its area.","2.1","measure surfaces","practice"),
    ("border","A rectangle is 7 cm wide and 9 cm long. Find its perimeter.","2.1","measure boundaries","practice"),
    ("ticket","Solve for x when 4x + 7 = 39. Check your result by substitution.","1.1","solve a linear equation","practice"),
    ("factor","Factorize x² + 9x + 20 and describe how the coefficients guide your choice.","1.2","factor a polynomial","practice"),
    ("joint","Use simultaneous equations to find two numbers with sum 13 and difference 3.","1.3","solve a system","practice"),
    ("median","पाँच रीडिंग 3, 7, 8, 11, 16 की माध्यिका निकालिए।","3.1","summarize observations","practice"),
    ("average","Teen din ke readings 14, 18 aur 22 hain. Inka mean kya hai?","3.1","summarize observations","practice"),
    ("exam","A spinner has eight equal sectors. Find the probability of landing on one of three shaded sectors.","4.1","describe chance","active assessment"),
    ("archive","Explain whether the mean must change when two observations are swapped.","3.1","summarize observations","classify only"),
]
def build():
    items=[]
    for key,text,exercise,objective,scope in ROWS:
        result=analyze(text)
        digest=hashlib.sha256(json.dumps([text,exercise,objective,scope],ensure_ascii=False).encode()).hexdigest()
        items.append(dict(id=key,revision=digest,text=text,exercise=exercise,objective=objective,scope=scope,
                          suggested={k:result[k] for k in ("chapter","concepts","difficulty","cognitive")},duplicates=[
                              other for other,body,*_ in ROWS if other!=key and normalize(text)==normalize(body)]))
    return {"version":1,"chapters":list(CHAPTERS),"concepts":sum(CHAPTERS.values(),[]),"items":items}
if __name__=="__main__":
    print(json.dumps(build(),indent=2,ensure_ascii=False))
