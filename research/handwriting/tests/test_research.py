import json
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from mathlogs_htr.data import CLEAN_QUAD, homography, sha, validate_manifest
from mathlogs_htr.metrics import canonical, edit_distance, make_case, mark_text, ocr_metrics, rank, reliability
from mathlogs_htr.models import ctc_beam, ctc_greedy
from mathlogs_htr.train import ensure_real_training


def test_manifest_rejects_bytes_and_writer_or_parent_leakage(tmp_path):
    items = []
    for index in range(2):
        image = tmp_path / f"{index}.png"
        Image.new("RGB", (8, 8), (index, 0, 0)).save(image)
        items.append({"id": str(index), "image": image.name, "split": ["train", "test"][index],
                      "group": str(index), "source_id": str(index), "sha256": sha(image)})
    assert validate_manifest(items, tmp_path) == {"train": 1, "test": 1}
    with pytest.raises(ValueError, match="group leakage"):
        validate_manifest([items[0], {**items[1], "group": "0"}], tmp_path)
    with pytest.raises(ValueError, match="source_id leakage"):
        validate_manifest([items[0], {**items[1], "source_id": "0"}], tmp_path)
    with pytest.raises(ValueError, match="Duplicate"):
        validate_manifest([items[0], {**items[1], "image": items[0]["image"], "sha256": items[0]["sha256"]}], tmp_path)


def test_homography_matches_identity():
    assert np.allclose(homography(CLEAN_QUAD, CLEAN_QUAD), [1,0,0,0,1,0,0,0])


def test_constrained_scoring_preserves_invalid_top_one_evidence():
    record = {"kind": "mark", "label": "25", "hypotheses": [{"text": "25"}, {"text": "15"}]}
    metrics = ocr_metrics([record], 20)
    assert metrics["exact_marks_raw_all"]["n"] == 1
    assert metrics["invalid_mark_accepted"]["n"] == 1
    assert mark_text("15/20") is None
    assert mark_text("0") == 0


def test_edit_metrics_and_duplicate_candidates_preserve_ambiguous_ids():
    assert canonical("  K.  Menon ") == "k menon"
    assert edit_distance("12", "2") == 1
    case = make_case({"split": "test", "label": "Asha Rao", "origin": "synthetic"})
    pred = rank([{"text": "Asha Rao"}], case.roster)
    assert case.cohort == "duplicate"
    assert pred[0][1] == pred[1][1]
    absent = make_case({"split": "test", "label": "Ananya Sen", "origin": "synthetic"})
    assert absent.truth is None
    assert all(name != "Ananya Sen" for _, name in absent.roster)
    assert reliability([0, 1], [False, True])["brier"] == 0


def test_contributor_evaluation_requires_explicit_roster_truth():
    with pytest.raises(ValueError, match="rights-cleared roster"):
        make_case({"origin": "authorized_contributor", "split": "test", "label": "Example Person"})
    case = make_case({"roster_case": {"cohort": "absent", "truth": None, "roster": [["A", "Example A"], ["B", "Example B"]]}})
    assert case.truth is None and len(case.roster) == 2
    with pytest.raises(ValueError, match="target conflicts"):
        make_case({"roster_case": {"cohort": "present", "truth": "C", "roster": [["A", "Example A"], ["B", "Example B"]]}})


def test_ctc_repeat_requires_blank_between_identical_characters():
    p = np.array([[.1,.9], [.1,.9], [.9,.1], [.1,.9]])
    assert ctc_greedy(p, ["", "7"]).text == "77"
    assert ctc_beam(p, ["", "7"])[0].text == "77"


def test_trocr_training_refuses_synthetic_only():
    with pytest.raises(ValueError, match="insufficient rights-cleared"):
        ensure_real_training([{"split": "train", "origin": "synthetic"}], {"min_real_train_writers": 1})


def test_manifest_register_and_answer_sheet_layouts_match_source_pixels():
    root = Path("data/synthetic-v1")
    manifest = root / "manifest.jsonl"
    if not manifest.exists():
        pytest.skip("Generate synthetic fixtures to exercise document crops.")
    rows = {row["id"]: row for row in map(json.loads, manifest.read_text().splitlines())}
    pages = list((root / "documents").glob("*.json"))
    assert len(pages) == 16
    for path in pages:
        item = json.loads(path.read_text())
        assert sha(root / item["image"]) == item["sha256"]
        with Image.open(root / item["image"]) as image:
            for cell in item["cells"]:
                row = rows[cell["id"]]
                assert row["split"] == item["split"] and row["group"] == item["group"]
                with Image.open(root / row["image"]) as source:
                    assert source.tobytes() == image.crop(cell["box"]).tobytes()
