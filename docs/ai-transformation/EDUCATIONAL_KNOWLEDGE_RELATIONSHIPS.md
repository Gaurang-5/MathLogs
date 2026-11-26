# Educational relationships

Represent subject/chapter/topic membership and question-to-concept/objective links as tenant-scoped PostgreSQL relations. Prerequisite edges carry origin, reviewer, source revision and status. Suggestions require review. Similarity alone establishes no prerequisite or causal dependency. Detect cycles before accepting a prerequisite edge into a directed curriculum view.

The framework-independent relationships.py module demonstrates queries over an already authorized set of revisions. It finds factorization questions, questions requiring a prerequisite, shared objectives and multi-concept questions. Its prerequisite lookup uses teacher-verified edges by default. It has no database authority. The caller must filter the corpus before invoking it. A graph database is unnecessary for these bounded lookups. Persistent links, editing and cycle validation remain migration work.
