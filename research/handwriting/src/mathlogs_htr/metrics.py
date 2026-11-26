from dataclasses import dataclass
from decimal import Decimal
import re
import unicodedata

import numpy as np

from .data import NAMES


def canonical(text):
    text = unicodedata.normalize("NFKC", text).casefold()
    return " ".join("".join(c if c.isalnum() or unicodedata.category(c).startswith("M") else " " for c in text).split())


def edit_distance(left, right):
    costs = list(range(len(right) + 1))
    for i, char in enumerate(left, 1):
        next_costs = [i]
        for j, other in enumerate(right, 1):
            next_costs.append(min(costs[j] + 1, next_costs[-1] + 1, costs[j-1] + (char != other)))
        costs = next_costs
    return costs[-1]


def mark_text(text):
    text = text.strip()
    return Decimal(text) if re.fullmatch(r"-?[0-9]{1,4}(\.[0-9]{1,3})?", text) else None


def read_mark(hypotheses, maximum):
    for hypothesis in hypotheses:
        value = mark_text(hypothesis["text"])
        if value is not None and 0 <= value <= maximum:
            return value
    return None


def phonetic(text):
    # Coarse Latin consonant key for an ablation. Evaluate separately from main policy.
    groups = str.maketrans("bfpvcgjkqsxzdtlmnr", "111122222222334556")
    return tuple(word[0] + re.sub(r"(.)\1+", r"\1", re.sub("[aeiouyhw]", "", word[1:]).translate(groups))
                 for word in canonical(text).split())


@dataclass
class Case:
    cohort: str
    truth: str | None
    roster: list[tuple[str, str]]


def make_case(row):
    if "roster_case" in row:
        supplied = row["roster_case"]
        case = Case(supplied["cohort"], supplied["truth"], [tuple(item) for item in supplied["roster"]])
        ids = [identifier for identifier, _ in case.roster]
        if len(ids) < 2 or len(set(ids)) != len(ids) or case.cohort not in {"present", "duplicate", "absent"}:
            raise ValueError("Invalid roster fixture")
        if (case.cohort == "absent" and case.truth is not None) or (case.cohort != "absent" and case.truth not in ids):
            raise ValueError("Roster target conflicts with the declared cohort")
        return case
    if row.get("origin") != "synthetic":
        raise ValueError("Supply a rights-cleared roster fixture or pass --skip-roster")
    labels = NAMES[row["split"]]
    index = labels.index(row["label"])
    roster = [(f"S{i}", value) for i, value in enumerate(labels)]
    if index in {1, 6}:
        return Case("absent", None, [item for item in roster if item[0] != f"S{index}"])
    if index == 4:
        return Case("duplicate", f"S{index}", [*roster, ("duplicate", row["label"])])
    return Case("present", f"S{index}", roster)


def rank(hypotheses, roster, use_nbest=True, use_phonetic=False):
    candidates = []
    for identifier, name in roster:
        text = canonical(name)
        tokens = set(text.split())
        best = -1
        for index, item in enumerate(hypotheses if use_nbest else hypotheses[:1]):
            query = canonical(item["text"])
            if not query:
                continue
            query_tokens = set(query.split())
            similarity = 1 - edit_distance(text, query) / max(len(query), len(text), 1)
            jaccard = len(tokens & query_tokens) / max(1, len(tokens | query_tokens))
            bonus = 0.04 if use_phonetic and phonetic(query) == phonetic(text) else 0
            best = max(best, 0.85 * similarity + 0.15 * jaccard + bonus - 0.10 * index)
        candidates.append((identifier, best, text))
    return sorted(candidates, key=lambda item: (-item[1], item[0]))


def feature(candidates):
    top, runner = candidates[:2]
    duplicated = sum(item[2] == top[2] for item in candidates) > 1
    return np.array([1., top[1], top[1] - runner[1], float(duplicated)])


def fit_calibrator(features, actual):
    x = np.stack(features)
    y = np.array(actual, dtype=float)
    weights = np.zeros(x.shape[1])
    for _ in range(500):
        probability = 1 / (1 + np.exp(-np.clip(x @ weights, -30, 30)))
        weights -= 0.3 * ((x.T @ (probability - y) / len(y)) + 0.025 * np.r_[0, weights[1:]])
    return weights


def reliability(probability, actual):
    p = np.array(probability)
    y = np.array(actual, dtype=float)
    bins = []
    for left in np.linspace(0, .8, 5):
        mask = (p >= left) & (p < left + .2 + (1e-9 if left >= .8 else 0))
        if mask.any():
            bins.append({"lower": float(left), "count": int(mask.sum()), "confidence": float(p[mask].mean()),
                         "accuracy": float(y[mask].mean())})
    return {"brier": float(np.mean((p-y)**2)),
            "ece_5bins": sum(b["count"] * abs(b["confidence"] - b["accuracy"]) for b in bins) / len(p), "bins": bins}


def ratio(num, den):
    return {"n": int(num), "d": int(den), "rate": float(num / den) if den else None}


def ocr_metrics(rows, maximum):
    names = [row for row in rows if row["kind"] == "name"]
    marks = [row for row in rows if row["kind"] == "mark"]
    pairs = [(canonical(row["label"]), canonical(row["hypotheses"][0]["text"])) for row in names]
    mark_pairs = [(mark_text(row["label"]), mark_text(row["hypotheses"][0]["text"]), read_mark(row["hypotheses"], maximum)) for row in marks]
    valid = [(truth, raw, constrained) for truth, raw, constrained in mark_pairs if truth is not None and 0 <= truth <= maximum]
    invalid = [(truth, raw, constrained) for truth, raw, constrained in mark_pairs if truth is None or not 0 <= truth <= maximum]
    return {
        "cer": ratio(sum(edit_distance(a, b) for a, b in pairs), sum(len(a) for a, _ in pairs)),
        "wer": ratio(sum(edit_distance(a.split(), b.split()) for a, b in pairs), sum(len(a.split()) for a, _ in pairs)),
        "exact_name": ratio(sum(a == b for a, b in pairs), len(pairs)),
        "raw_exact_name": ratio(sum(unicodedata.normalize("NFC", row["label"]) == unicodedata.normalize("NFC", row["hypotheses"][0]["text"]) for row in names), len(names)),
        "exact_marks_raw_all": ratio(sum(truth == raw for truth, raw, _ in mark_pairs), len(marks)),
        "exact_marks_raw_valid": ratio(sum(truth == raw for truth, raw, _ in valid), len(valid)),
        "exact_marks_constrained_valid": ratio(sum(truth == constrained for truth, _, constrained in valid), len(valid)),
        "invalid_mark_accepted": ratio(sum(constrained is not None for _, _, constrained in invalid), len(invalid)),
        "marks_rescued": sum(raw != truth and constrained == truth for truth, raw, constrained in valid),
        "marks_degraded": sum(raw == truth and constrained != truth for truth, raw, constrained in valid),
    }


def roster_metrics(validation, test, use_nbest=True, use_phonetic=False):
    def cases(rows):
        for row in rows:
            if row["kind"] == "name":
                case = make_case(row)
                candidates = rank(row["hypotheses"], case.roster, use_nbest, use_phonetic)
                yield row, case, candidates, feature(candidates)

    dev = list(cases(validation))
    weights = fit_calibrator([f for _, _, _, f in dev], [c.truth == ranks[0][0] and c.cohort != "duplicate" for _, c, ranks, _ in dev])
    def predict(f):
        return float(1 / (1 + np.exp(-np.clip(f @ weights, -30, 30))))

    def may_accept(f, threshold, probability):
        return not f[3] and f[1] >= .72 and f[2] >= .07 and probability >= threshold

    outcomes = list(cases(test))
    # Pick coverage on validation only, with a 10% empirical false-match target.
    threshold = 1.01
    for candidate in (.50, .60, .70, .80, .90, .95):
        proposed = [(c, r) for _, c, r, f in dev if may_accept(f, candidate, predict(f))]
        if proposed and sum(c.truth != r[0][0] for c, r in proposed) / len(proposed) <= .1:
            threshold = candidate
            break
    accepted = [(c, r) for _, c, r, f in outcomes if may_accept(f, threshold, predict(f))]
    known = [(c, r) for _, c, r, _ in outcomes if c.cohort == "present"]
    absent = sum(c.cohort == "absent" for _, c, _, _ in outcomes)
    duplicate = sum(c.cohort == "duplicate" for _, c, _, _ in outcomes)
    exact_correct = 0
    for row, case, _, _ in outcomes:
        matches = [sid for sid, name in case.roster if canonical(name) == canonical(row["hypotheses"][0]["text"])]
        exact_correct += len(matches) == 1 and matches[0] == case.truth
    return {
        "threshold_from_validation": threshold, "calibration_weights": weights.tolist(),
        "unique_exact_top1": ratio(exact_correct, len(known)),
        "top1_present": ratio(sum(c.truth == r[0][0] for c, r in known), len(known)),
        "top3_present": ratio(sum(c.truth in [item[0] for item in r[:3]] for c, r in known), len(known)),
        "identification_all_cases": ratio(sum(c.truth == r[0][0] for c, r in accepted), len(outcomes)),
        "false_matches_per_accepted": ratio(sum(c.truth != r[0][0] for c, r in accepted), len(accepted)),
        "coverage": ratio(len(accepted), len(outcomes)),
        "absent_false_accept": ratio(sum(c.cohort == "absent" for c, _ in accepted), absent),
        "duplicate_abstention": ratio(duplicate - sum(c.cohort == "duplicate" for c, _ in accepted), duplicate),
        "calibration": reliability([predict(f) for _, _, _, f in outcomes],
            [c.truth == r[0][0] and c.cohort != "duplicate" for _, c, r, _ in outcomes]),
    }
