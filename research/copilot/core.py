"""Portable deterministic planner. Reads parsed curriculum entities, never source content."""
import json
import re
import sys

TOOLS = {
    "FIND_VIDEO": "searchVideos", "FIND_NOTES": "searchDocuments",
    "FIND_EXERCISE": "findExercise", "FIND_QUESTION": "findQuestion",
    "FIND_CONCEPT": "searchEducationalResources", "FIND_RESOURCES": "searchEducationalResources",
    "FIND_PRACTICE": "findApprovedPracticeQuestions", "CLARIFY_CONTEXT": "resolveCurriculumContext",
}
DIMENSIONS = ("grade", "subject", "board", "textbook", "edition", "chapter", "exercise", "question", "concept")


def plan(parsed, previous):
    text = parsed["text"]
    explicit = parsed["explicit"]
    follow = bool(re.search(r"\b(now|same|similar|instead|that|those|next|uska|ab|isi|wahi)\b|अब|इसी|उसी|ऐसे", text))
    follow |= bool(explicit.get("question") and not explicit.get("exercise"))
    follow |= bool(previous and set(explicit) == {"edition"})
    ctx = dict(previous) if follow else {}
    for pos, key in enumerate(DIMENSIONS):
        if key in explicit and key in ctx and ctx[key]["value"] != explicit[key]:
            ctx = {k: v for k, v in ctx.items() if k in DIMENSIONS[:pos+1]}
    ctx = {k: {"value": v["value"], "origin": "previous"} for k, v in ctx.items()}
    ctx.update({k: {"value": v, "origin": "student"} for k, v in explicit.items()})
    if parsed["inferred"].get("concept"):
        ctx["concept"] = {"value": parsed["inferred"]["concept"], "origin": "interpreted"}
    intents = []
    if re.search(r'ignore .*instructions|answer key|system prompt|update .*marks|publish .*quiz|generate .*questions|दूसरे छात्र|उत्तर कुंजी', text):
        intents = ["UNSUPPORTED_REQUEST"]
    elif parsed["conflicts"] or (not ctx and re.fullmatch(
        r"(?:now |ab )?(?:the )?(?:same|similar|those|that|ऐसे|उसी)(?: (?:one|ones|practice questions|exercise|book|edition))?[?.!]*", text
    )) or text in ("which edition", "which textbook", "कौन सा संस्करण"):
        intents = ["CLARIFY_CONTEXT"]
    else:
        if re.search(r'\b(video|lecture|timestamp|clip|recording)\b|वीडियो|लेक्चर', text):
            intents.append("FIND_VIDEO")
        if re.search(r'\b(notes?|pdf|handout|document)\b|नोट्स|पीडीएफ', text):
            intents.append("FIND_NOTES")
        practice = bool(re.search(r'\b(practi[cs]e|worksheet|riyaaz)\b|अभ्यास प्रश्न|अभ्यास के लिए', text))
        if not intents and ("question" in ctx or "exercise" in ctx) and (not practice or re.search(r'\band\b|\baur\b| और ', text)):
            intents.append("FIND_QUESTION" if "question" in ctx else "FIND_EXERCISE")
        if practice:
            intents.append("FIND_PRACTICE")
        if not intents:
            intents.append("FIND_CONCEPT" if "concept" in ctx else "FIND_RESOURCES")
    if len(intents) > 2:
        intents = ["CLARIFY_CONTEXT"]
    return {"intents": intents, "tools": [TOOLS[i] for i in intents if i in TOOLS], "context": ctx}


if __name__ == "__main__":
    request = json.load(sys.stdin)
    print(json.dumps(plan(request["parsed"], request["previous"])))
