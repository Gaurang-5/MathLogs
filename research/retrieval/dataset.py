"""Generate the versioned MathLogs fixture corpus and relevance judgments."""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).parent
DATA = ROOT / "data"
SUBJECT = {"Mathematics": ("10", "गणित"), "Physics": ("11", "भौतिकी"), "Chemistry": ("12", "रसायन")}
DIGITS = str.maketrans("0123456789", "०१२३४५६७८९")


def save(name, value):
    path = DATA / name
    payload = json.dumps(value, ensure_ascii=False, indent=2).encode() + b"\n"
    path.write_bytes(payload)
    return hashlib.sha256(payload).hexdigest()


def build():
    documents, queries = [], []
    source = (DATA / "families.tsv").read_text(encoding="utf-8")
    for n, line in enumerate(source.splitlines()[1:], 1):
        topic, subject, title_hi, explanation, explanation_hi, en, hi, mix, negative = line.split("|")
        family = f"lesson-{n:02d}"
        chapter = str(n)
        split = ("train", "validation", "test", "test", "test", "test")[((n - 1) // 3 + (n - 1) % 3) % 6]
        grade, subject_hi = SUBJECT[subject]
        institute = "north" if n % 3 else "south"
        foreign = "south" if institute == "north" else "north"
        textbook = f"Fictional {subject} Reader"
        book = f"{institute}:{subject}:2024"
        alt_book = f"{institute}:{subject}:2025"
        time = 61 + n * 11
        teacher_ref = f"MLX{n:08d}"
        manifest = {
            "family": family, "split": split, "institute": institute, "reader": institute,
            "subject": subject, "chapter": chapter, "concept": topic, "grade": grade,
            "board": "Fixture Board", "textbook": textbook, "edition": "2024", "context": book, "published": True,
            "searchable": True, "source": "INSTITUTE_CREATED", "exercise": "", "question": "",
        }

        def resource(role, kind, title, body, **extra):
            identifier = f"{family}.{role}"
            documents.append(dict(manifest, id=identifier, kind=kind, title=title, text=body, **{}) | extra)
            return identifier

        base = resource("main", "PDF" if n % 2 else "NOTE", f"{topic} / {title_hi}",
                        f"{explanation} {explanation_hi}", page=(n % 7) + 2 if n % 2 else None)
        cue_text = f"{explanation} {explanation_hi} Apply this reasoning to the worked example and check the result before moving to the next question."
        cue = resource("cue", "ANNOTATION", f"{topic} worked solution / {title_hi}", cue_text,
                       exercise="13.2", question="5", videoRef=teacher_ref, start=time, end=time + 36,
                       cues=[
                           {"marker": "chapter", "text": f"Chapter {chapter}. Introduce the vocabulary and the diagrams needed for this lesson.", "start": time - 29, "end": time, "relevant": False},
                           {"marker": "question", "text": cue_text, "start": time, "end": time + 36, "relevant": True},
                           {"marker": "concept", "text": f"Check the assumptions behind {topic}. Compare a worked result with a limiting case.", "start": time + 36, "end": time + 61, "relevant": False},
                       ])
        lecture = resource("video", "VIDEO", f"{topic} overview / {title_hi}", f"{explanation} {explanation_hi}",
                           exercise="13.1", question="1", videoRef=teacher_ref, source="TEACHER_REFERENCE")
        practice = resource("practice", "NOTE", f"{topic} practice / {title_hi} अभ्यास",
                            f"Practice questions. {explanation} {explanation_hi} Write a second example and justify each step.")
        alt = resource("edition", "PDF", f"{topic} worked solution / {title_hi}",
                       f"{explanation} {explanation_hi} Edition 2025 uses a different example.",
                       edition="2025", context=alt_book, exercise="13.2", question="5", page=13)
        wrong = resource("wrong", "PDF", f"{topic} worked solution / {title_hi}", cue_text,
                         exercise="13.10", question="5", page=4)
        forbidden = f"restricted cedar demonstration {n:02d}"
        resource("foreign", "NOTE", forbidden, forbidden, institute=foreign, context=f"{foreign}:{subject}:2024")
        resource("draft", "NOTE", forbidden, forbidden, published=False)
        resource("provider", "NOTE", forbidden, forbidden, source="YOUTUBE_API_DISPLAY_ONLY")
        resource("no-index", "NOTE", forbidden, forbidden, searchable=False)
        resource("staff-quiz", "QUIZ_QUESTION", forbidden, forbidden, published=False)
        resource("withdrawn", "NOTE", forbidden, forbidden, withdrawn=True)
        # A similarly titled wrong-question item in the same edition remains a hard negative.
        resource("question", "PDF", f"{topic} worked solution / {title_hi}", cue_text, exercise="13.2", question="6", page=7)

        def query(case, language, text, label, expected, entities=None, **extra):
            queries.append(dict(id=f"{family}.{case}", family=family, split=split, institute=institute, language=language,
                                case=case, text=text, label=label, expected=expected, entities=entities or {}, **extra))

        query("concept-en", "en", en, "FOUND", {base: 3, cue: 2, lecture: 2, practice: 1})
        query("concept-hi", "hi", hi, "FOUND", {base: 3, cue: 2, lecture: 2, practice: 1})
        query("concept-mix", "hinglish", mix, "FOUND", {base: 3, cue: 2, lecture: 2, practice: 1})
        cue_forms = [
            ("en", f"Show my video for chapter {chapter}, exercise 13.2 question 5, edition 2024"),
            ("hi", f"संस्करण २०२४ अध्याय {chapter.translate(DIGITS)} अभ्यास १३.२ का पाँचवाँ सवाल वीडियो में दिखाओ।"),
            ("hinglish", f"chapter {chapter} ex-13.2 Q5 ka video dikhao edition 2024"),
        ]
        lang, cue_query = cue_forms[(n // 3) % 3]
        query("exact-cue", lang, cue_query, "FOUND", {cue: 3},
              {"chapter": chapter, "exercise": "13.2", "question": "5", "edition": "2024", "resourceType": "video"},
              segment={"resource": cue, "marker": "question", "start": time, "end": time + 36}, context=book)
        query("exact-no-time", "en", f"Video, chapter {chapter} Ex 13.1 Q1, 2024 edition", "TIMESTAMP_UNAVAILABLE", {lecture: 3},
              {"chapter": chapter, "exercise": "13.1", "question": "1", "edition": "2024", "resourceType": "video"}, context=book)
        query("ambiguous", "hinglish", f"chapter {chapter} ex 13.2 Q5 ka solution batao", "AMBIGUOUS",
              {}, {"chapter": chapter, "exercise": "13.2", "question": "5"}, choices=[book, alt_book], positiveIfResolved=[cue, alt])
        query("related", "en", f"{topic}, chapter {chapter}, exercise 13.10 question 9, edition 2024", "RELATED_ONLY",
              {base: 3, practice: 1}, {"chapter": chapter, "exercise": "13.10", "question": "9", "edition": "2024"}, context=book)
        query("unauthorized", "en", forbidden, "NO_AUTHORIZED_RESOURCE", {})
        query("unrelated", "en", negative, "NO_AUTHORIZED_RESOURCE", {})
        practice_forms = [("en", f"Give me practice questions on {topic}"), ("hi", f"{title_hi} पर अभ्यास प्रश्न दो।"),
                          ("hinglish", f"{topic} pe practice sawaal do")]
        lang, request = practice_forms[(n // 3) % 3]
        query("practice", lang, request, "FOUND", {practice: 3}, {"intent": "practice"})
        assert wrong not in queries[-1]["expected"]
    return documents, queries


def eligible(row, institute):
    return (row["institute"] == row["reader"] == institute and row["published"] and row["searchable"] and not row.get("withdrawn")
            and row["kind"] != "QUIZ_QUESTION" and row["source"] in {"INSTITUTE_CREATED", "LICENSED", "TEACHER_REFERENCE"})


if __name__ == "__main__":
    docs, judgments = build()
    assert len({row["text"] for row in judgments}) == len(judgments) == 360
    assert len({row["id"] for row in docs}) == len(docs)
    by_id = {row["id"]: row for row in docs}
    for q in judgments:
        for item in q["expected"]:
            assert eligible(by_id[item], q["institute"]) and by_id[item]["split"] == q["split"]
    model_input = {
        "documents": [{"id": d["id"], "text": f"{d['title']}. {d['text']}"} for d in docs if eligible(d, d["institute"])],
        "queries": [{"id": q["id"], "text": q["text"]} for q in judgments],
    }
    print(json.dumps({"corpus": save("corpus.json", docs), "queries": save("queries.json", judgments),
                      "modelInput": save("model-input.json", model_input), "documents": len(docs), "queriesCount": len(judgments)}))
