# Commercial cost model

All prices are in USD and were checked 25 November 2026. These are planning scenarios, including workload assumptions that have yet to be measured. The local regression run had no paid calls. Actual MathLogs OCR accuracy, provider usage, CPU load, billed rates, storage plan and teacher time remain unmeasured.

## Published rates and unit assumptions

Gemini Developer API standard rates per million input/output tokens include 3.5 Flash-Lite $0.30/$2.50, 3 Flash Preview for text/image/video $0.50/$3.00, and 3.8 Flash $0.75/$3.75 through December 2026 and $1.50/$7.50 from January 2027. Output assumptions include billable thinking. Text embeddings use gemini-embedding-001 at $0.15/M tokens as a hosted comparison for rights-cleared content. Local E5 has no per-token provider fee and incurs measured CPU and operating cost. R2 Standard list price is $0.015/GB-month, $4.50/M Class A operations and $0.36/M Class B operations. Account-level free allowances, rounded billing and plans vary by usage. [Gemini official pricing](https://aistudio.google.com/docs/pricing) · [R2 official pricing](https://developers.cloudflare.com/r2/pricing/)

Per request model estimate is (input tokens × input rate + billable output tokens × output rate) / 1,000,000. For fallback, multiply its additional cost by the estimated fallback probability. Scenarios include accepted and rejected requests. Log unknown-billed failures as estimated until verified against the invoice.

| Feature | Unit assumption | Estimated variable cost per unit |
| --- | --- | --- |
| QR-free reviewed scan | 1 score crop at 1,600/120 input/output tokens on Lite, 10% use an additional 1,600/220 on Flash; local name scoring. | $0.0009825 per sheet using December-era Flash rate, $0.001185 from January. Local name inference and teacher review are separate. |
| Fixed-template bulk register | 100 rows per register, five Lite groups of 1,800/300 tokens each; 10% of groups use an additional Flash call at 1,800/350. | $0.00778125 per register, $0.0091125 from January. Validate that batching does not corrupt row pairing. |
| Document processing | 20-page average, 20% scanned documents need 20 Lite page reads at 1,200/500 tokens. Other documents use local extraction. | $0.00644 blended per document for model extraction. An all-scan document on these inputs is $0.03220. A separate 30×450-token embedding pass would add $0.002025 at the hosted rate. |
| Embeddings | 500 tokens per chunk/query on gemini-embedding-001. | $0.000075 per hosted operation, with re-embedding charged at the same modelled rate. |
| Copilot conversation | Four synthesis turns at 3,500/500 input/output tokens on Lite. Retrieval and evidence-only turns can use deterministic tools. | $0.00920 per four-turn synthesized conversation, plus retrieval depending on the implementation. |
| Quiz/assessment generation | One Flash Preview draft at 8,000/3,500, with 10% adding one Lite call at the same length. Approved bank search, deterministic assembly and teacher editing are separate. | $0.015615 per draft. A policy-compliant Lite-only 8,000/3,500 call is $0.01115, pending measured equivalence. |
| Handwritten answer review | Optional later cloud comparison at 1,500/400 on Lite per checked page; local preprocessing and symbolic verification. | $0.00145 per synthetic/reference page under this scenario. Excluded from launch totals, no automatic grading. |
| Student Intelligence, adaptive practice and finance | Rule-based or CPU aggregate pipeline, reuse SQL/services. CPU budget, support and data operations measured by batch workload. | $0 marginal model API for the deterministic path. Local computation and storage remain real costs. |

## Monthly usage scenarios

| Monthly workload | Low | Medium | High |
| --- | ---: | ---: | ---: |
| Optional individual scan sheets | 300 | 2,000 | 10,000 |
| Bulk registers | 100 | 700 | 3,000 |
| Documents extracted | 50 | 250 | 1,000 |
| Chunk/query embedding operations | 2,500 | 15,000 | 60,000 |
| Four-turn synthesized Copilot conversations | 100 | 800 | 4,000 |
| Optional quiz drafts | 100 | 500 | 2,000 |
| Variable API total using December rate assumptions | $4.06 | $25.31 | $112.14 |
| Change from doubled 3.8 Flash fallback rate in January, all else equal | +$0.19 | +$1.34 | +$6.02 |
| First-release workload subset, excluding individual scans and quiz drafts | $2.21 | $15.54 | $71.08 |
| Object storage usage in GB-month | 10 | 50 | 200 |
| Class A / B operations | 25k / 75k | 100k / 400k | 400k / 2M |
| R2 gross linear equivalent, before free tier and billing increments | $0.29 | $1.34 | $5.52 |

Document extraction totals exclude embeddings and the embedding row covers both chunk and query embeddings. This avoids charging the illustrative document embedding twice. If the pilot uses evidence-only Copilot or the CPU embedding path, the corresponding hosted charges drop, with local load to measure. Costs omit tax, response sizes outside the stated scenario, other model routes, unbudgeted retries, transcription, observability, incident recovery and labor. Measure end-to-end reviewed outcomes and full contribution margin before setting product prices.

## YouTube quota, hosting and training

- **YouTube quota.** Model 5, 25 or 100 channels fully synced on a peak day. Assume two calls per channel for channels/playlist listing, plus 2, 4 or 10 pages of playlistItems calls and one batched videos lookup per page. At one unit per call this is 30, 250 or 2,200 units/day before failures and proactive checks. Refresh staggering lowers average load. The published default is 10,000 units/day for most endpoints, plus separate daily search and upload allotments. Caption listing/downloading is excluded from launch. If approved, 50 + 200 units per video for one track implies a theoretical 40 videos per day when no other APIs use quota. No per-request price is assumed. Account quota and approval are separate. [YouTube quota](https://developers.google.com/youtube/data/determine_quota_cost) · [Caption list](https://developers.google.com/youtube/data/reference/rest/v3/captions/list) · [Caption download](https://developers.google.com/youtube/data/reference/rest/v3/captions/download)
- **Application hosting.** Start in the existing application and database footprint when capacity measurements support it. Public Heroku comparison points are $7/month Basic 512 MB, $50/month Standard-2X 1 GB and Postgres Essential-0/1/2 at $5/$9/$20. These are plan examples, not checked deployment inventory. Run a separate same-codebase worker if parsing or queues compete with requests. At 100,000 384-dimensional float32 vectors, raw values occupy about 154 MB decimal before database/index overhead. Paid embedding is optional, and optional vector features require a staging capacity check. [Public plans](https://www.heroku.com/pricing/) · [pgvector on Heroku](https://devcenter.heroku.com/articles/pgvector-heroku-postgres)
- **Optional GPU and ASR.** Set an analyst range of $0.60–$1.80 per GPU hour before selecting a provider. Scenarios of 4, 20 and 80 hours imply $2.40–$7.20, $12–$36 and $48–$144 per research campaign, plus storage and retries. These are arithmetic estimates, not quoted provider rates. Benchmark CPU/MPS first and use remote training only after the data authority allows it. Benchmark authorized original-recording transcription by CPU minutes per audio hour, queue occupancy and reviewer correction minutes.
- **Budget controls.** Enforce per-institute quota and spending ceilings, bounded retries, max tokens by capability and account-level circuit breakers. Use a reservation ledger for uncertain bills, and an invoice reconciler before defining commercial margins. Measure teacher review time, annotation cost, confirmed-value volume and complaint/support minutes. All provider spend rows remain estimates until the stage gate measures actual data.
