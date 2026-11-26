# Student Copilot evaluation, 25 November 2026

## What the two suites measure

The orchestration suite has 108 distinct fictional interactions, 126 turns and 12 authored scenario families expanded across nine lessons. The labels cover seven intent classes. Two further intents, concept lookup and a direct context clarification, are exercised by unit tests. The authors wrote both the scenarios and expectations. There was no training split, independent teacher labeling or real student traffic. Repeated variants are correlated. A separate replay sent all 240 held-out Phase 4C queries through direct retrieval and through the Copilot. These scores answer different questions.

| Orchestration measure | Local result |
|---|---:|
| Exact intent set / tool set / task completion | 108/108 each |
| Macro F1 across the seven represented intents | 1.00 |
| Single-intent structured mock, exact intent set | 90/108 |
| Context carried into the expected exercise | 18/18 follow-ups |
| Exercise-only requests with exactly the expected citations | 9/9 |
| Correct citation projections / verified time ranges | 90/90 and 36/36 |
| Ambiguity detection / no-match detection | 9/9 and 18/18 |
| Incorrect recommendations / unauthorized disclosures | 0 / 0 |
| Service latency P50 / P95, 126 turns | 74.49 / 137.19 ms |

Citation checks compared source and revision IDs, title, page, video identifier, exercise and question to fixture records. Time ranges were checked separately. The comparison mock uses one Phase 4C intent per turn. It cannot express compound requests. Its accuracy measures the limitations of that particular mock. No generative model was evaluated.

## Retrieval regression

All 240 final responses matched direct retrieval on status and ordered top-five references, pages and time ranges. The 168 answerable queries yielded 76.93% Recall@5. English reached 80.36%, Hindi 75.00% and Hinglish 71.88%. Each remains below the 85% release threshold. The Copilot matched all 48 exact exercise cases and all 24 verified timestamp cases, detected 24/24 ambiguities and rejected 47/48 no-match cases. One false recommendation on an unanswerable query remains. Across these 240 queries, service latency P50 was 37.49 ms and P95 was 82.55 ms. Network transit and browser rendering are outside these timings.

Phase 4C originally recorded 76.34% overall. Its seed assigned random resource UUIDs and SQL uses those UUIDs to order equal scores. The first repeat of direct retrieval also returned 76.34%, with different per-language results. The evaluation seed now uses a fresh prefix and deterministic resource ordering. This changed tie ordering for the historical comparison. There is no measured retrieval lift attributable to the Copilot.

An initial Copilot replay incorrectly requested context for “similar triangle” and “same current.” One of those errors suppressed a relevant result. After restricting the clarification rule, the replay matched direct retrieval. Both cases informed that repair and are now regression cases. An independent repeat reproduced the per-scenario outcomes and all 240 projections. Acceptance thresholds were written before the first held-out run and remain unchanged. Independent teacher queries are still outstanding.

The local runs incurred zero external API charges, live YouTube requests and external inference calls. The harness also recorded zero outbound fetch attempts from the Copilot. Compute used the local Mac and PostgreSQL. Electricity, memory under load and hosted staging costs were unmetered. [Machine-readable measurements](evidence/phase-4d-local-results.json) · [Protocol](../../research/copilot/protocol.json) · [Reproduction instructions](../../research/copilot/README.md).
