"""Index rights and lifecycle regressions with no model and no network."""
import hashlib
import unittest

from dataset import build, eligible
from rank import ResearchIndex, passage
from temporal import windows
from units import records


def digest(row):
    return hashlib.sha256(passage(row).encode()).hexdigest()


class ResearchIndexTests(unittest.TestCase):
    def setUp(self):
        self.docs, self.queries = build()
        self.present = self.docs[0]
        self.key = self.present["id"]
        self.index = ResearchIndex()

    def test_only_approved_inputs_reach_unit_export(self):
        blocked = [row for row in self.docs if not eligible(row, row["reader"])]
        self.assertEqual(len(blocked), 216)
        self.assertTrue(all(not records(row) for row in blocked))
        self.assertEqual(sum(len(records(row)) for row in self.docs), 918)

    def test_stale_vectors_never_return_after_revision_change_or_deletion(self):
        vec = {self.key: [1, 0]}
        sources = {self.key: digest(self.present)}
        self.index.reconcile([self.present], vec, sources)
        self.assertEqual(self.index.cosine([1, 0], [self.present], self.present["institute"], self.present["split"]), {self.key: 1.0})
        self.assertEqual(self.index.cosine([1, 0], [self.present], "another", self.present["split"]), {})
        revised = {**self.present, "text": "Updated revision"}
        self.assertEqual(self.index.cosine([1, 0], [revised], revised["institute"], revised["split"]), {})
        self.index.reconcile([revised], vec, sources)
        self.assertEqual(self.index.entries, {})
        self.index.reconcile([self.present], vec, sources)
        self.index.reconcile([], vec, sources)
        self.assertEqual(self.index.entries, {})

    def test_disabled_publication_blocks_an_existing_vector_before_rebuild(self):
        self.index.reconcile([self.present], {self.key: [1, 0]}, {self.key: digest(self.present)})
        for changed in ({"published": False}, {"searchable": False}, {"source": "YOUTUBE_API_DISPLAY_ONLY"}, {"withdrawn": True}):
            row = self.present | changed
            self.assertEqual(self.index.cosine([1, 0], [row], row["institute"], row["split"]), {})

    def test_malformed_index_build_does_not_replace_previous_state(self):
        self.index.reconcile([self.present], {self.key: [1, 0]}, {self.key: digest(self.present)})
        new = {**self.present, "text": "Updated revision"}
        with self.assertRaises(ValueError):
            self.index.reconcile([new], {self.key: [float("nan")]}, {self.key: digest(new)})
        self.assertEqual(self.index.cosine([1, 0], [self.present], self.present["institute"], self.present["split"]), {self.key: 1.0})

    def test_every_window_reuses_teacher_cue_boundaries(self):
        cues = next(row["cues"] for row in self.docs if "cues" in row)
        starts = {cue["start"] for cue in cues}
        ends = {cue["end"] for cue in cues}
        for name in ("fixed", "overlap", "markers", "concept-block"):
            chunks = windows(cues, name, 28, 12)
            self.assertTrue(chunks)
            self.assertTrue(all(chunk["start"] in starts and chunk["end"] in ends for chunk in chunks))
        self.assertEqual(windows([], "fixed", 28, 0), [])


if __name__ == "__main__":
    unittest.main()
