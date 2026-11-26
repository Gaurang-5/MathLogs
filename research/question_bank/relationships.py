"""Review-side lookups over a caller-authorized set of revisions; no student access policy here."""
from dataclasses import dataclass


@dataclass(frozen=True)
class Edge:
    concept: str
    prerequisite: str
    origin: str
    reference: str


def prerequisites(concept, edges, allowed_origins=("teacher_verified",)):
    return sorted({e.prerequisite for e in edges if e.concept == concept and e.origin in allowed_origins and e.reference})


def questions(rows, *, concept=None, prerequisite=None, objective=None, multiple=False, edges=()):
    found = []
    for row in rows:
        labels = set(row["verified_concepts"])
        if concept and concept not in labels:
            continue
        if prerequisite and not any(prerequisite in prerequisites(c, edges) for c in labels):
            continue
        if objective and objective not in row["verified_objectives"]:
            continue
        if multiple and len(labels)<2:
            continue
        found.append((row["question_id"], row["revision"]))
    return found
