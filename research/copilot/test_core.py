import unittest
from core import plan


class PlannerTest(unittest.TestCase):
    @staticmethod
    def parsed(text, explicit=None, inferred=None):
        return dict(text=text, explicit=explicit or {}, inferred=inferred or {}, conflicts=[])

    def test_concept_and_missing_context(self):
        topic = self.parsed("खंडशः समाकलन", inferred={"concept":"integration by parts"})
        self.assertEqual(plan(topic,{})["intents"],["FIND_CONCEPT"])
        self.assertEqual(plan(self.parsed("which edition"),{})["tools"],["resolveCurriculumContext"])

    def test_qualifiers_within_standalone_content(self):
        for text in ("why do bulbs carry the same current?", "how to prove similar triangles?"):
            self.assertEqual(plan(self.parsed(text),{})["intents"],["FIND_RESOURCES"])
        self.assertEqual(plan(self.parsed("similar practice questions"),{})["intents"],["CLARIFY_CONTEXT"])

    def test_switch_clears_old_location(self):
        prior = {key:{"value":val,"origin":"student"} for key,val in (("textbook","first book"),("exercise","2.3"))}
        result = plan(self.parsed('now textbook "new book"',{"textbook":"new book"}),prior)
        self.assertNotIn("exercise",result["context"])

    def test_too_many_tools_asks_for_clarification(self):
        self.assertEqual(plan(self.parsed("video notes and practice"),{})["tools"],["resolveCurriculumContext"])
