# Current system audit

Snapshot taken 25 November 2026 from the local `codex/expo-app` worktree at `a86a36b`, with tracked and untracked work present. Branch listings, the other linked worktrees and the local source establish provenance. This worktree has later educational-library, YouTube, retrieval and Copilot changes. The public branch and deployed services provide separate evidence. The audit used repository source and an isolated PostgreSQL instance.

## Runtime and operations

| Surface | Repository finding |
| --- | --- |
| API | Node 22.x is declared at the root. Express 5.2, Prisma 5.22, TypeScript 5.9, Zod 4, JWT, bcryptjs and PostgreSQL. Host probes also used Node 26. The API serves built Vite assets and dynamic public HTML, short links and sitemap. |
| Web | React 19, Vite 7, React Router 7, TanStack Query 5, Tailwind 4, Recharts, Framer Motion, Axios, Sentry, PostHog, QR libraries and Capacitor 8. Web requests are generally deployed on same-origin `/api`. |
| Expo | Expo 58, React Native 0.88, Expo Router, TanStack Query, Axios, SecureStore and AsyncStorage, offline teacher mutations, camera, device file and notification integrations. The current manifest uses Unistyles 3.6.0. NativeWind appears in the requested target list, while the installed frontend architecture is the compatibility baseline. |
| Persistence | PostgreSQL, native full-text search for learning, optional Redis for cache/rate-limit paths. Prisma migrations add database invariants and trigger behavior used by legacy services. |
| Files | QR/barcode and PDFKit exports, PDF worker threads and isolated PDF parsing, private receipt/support/library storage in Cloudflare R2, Sharp image processing, preview/range behavior where defined by the route. Sticker research capture, operational score OCR and library ingestion have different permissions and retention rules. |
| AI | Gemini quiz generation, handwriting/score OCR, receipt OCR, in-memory quiz job lookup, PostgreSQL OCR caching, quota and retry paths. Smart Scan QR lookup and manual entry are available independently of bulk marks. |
| Deployment | `Procfile` runs Node web and Prisma release. Root `heroku-postbuild` builds web and server. EAS configuration exists at root and under mobile. No workflow files were found in the local or HEAD `.github/workflows` directory. Actual Heroku buildpacks/add-ons and EAS build status remain unverified. |

Sources include the [root](../../package.json), [server](../../server/package.json), [web](../../client/package.json) and [mobile](../../mobile/package.json) manifests, [Express startup](../../server/src/index.ts), [web client](../../client/src/utils/api.ts), [mobile client](../../mobile/services/api.ts), and [Procfile](../../Procfile).

## Domain and integration inventory

| Domain | Current responsibilities and compatibility anchors |
| --- | --- |
| Accounts, institutes and support | Institute onboarding, plan gates, teacher auth/invites, role resolution, durable sessions, super-admin reauthentication, audit, support sessions, support attachments and linked communication settings. |
| Admissions and teaching | Public registration and status, approvals, stable institute-scoped IDs, enrollment lifecycle, re-enrollment, identity review, teacher-scoped batches, QR and printable exports. Student and enrollment identities are separate. |
| Assessments | Test and roster management, marks and corrections, audit and replay, results and PDFs, online quizzes, quiz lifecycle and analytics, public quiz onboarding, student submission/autosave/heartbeat and live monitoring. |
| Fees and financials | Both current-due and month-coverage modes, explicit enrollment fee selection, installments and assignments, custom invoices, payment allocation, UPI evidence, pending and transaction PDFs, reconciliation. |
| Billing | The catalogue defines Marketplace at INR 99 once with an INR 0 promotion, Quiz at INR 249 monthly or 2,499 yearly, Enterprise at INR 499 monthly or 4,999 yearly. All allow unlimited students. Quiz and Enterprise each advertise 14 trial days and five included credits. Included credits expire or refresh by lifecycle, whereas purchased lifetime credits remain. Preserve integer paise, transitions and entitlements against the implementation. |
| Providers | Razorpay orders, subscriptions, reconciliation and raw-body webhooks. Meta WhatsApp and SMTP queue delivery, plus direct OTP and other existing sends. Gemini AI/OCR. Private R2. Fixture YouTube adapter. Sentry runtime/build reporting and optional Redis cache/rate limiting. |
| Student, parent and public | Student OTP/account selection, authenticated dashboards, quizzes and published resources, parent fee/status entry points, public institute marketplace/claims/leads/listings, static assets, SEO and redirects. |
| Learning and research | Local content and video lifecycle, structured retrieval and restricted evidence-only Copilot. Handwriting checkpoints and retrieval experiments remain in research. See [AI migration](AI_MODULE_MIGRATION_PLAN.md). |

The [route inventory](evidence/api-endpoints.csv), [catalog inventory](DATABASE_MIGRATION_STRATEGY.md), [worker inventory](WORKER_MIGRATION_PLAN.md), [source and test index](evidence/source-inventory.csv), and [environment references](evidence/environment-references.csv) provide the detailed source references. Environment references contain names and locations. Computed settings, fallback aliases and deployment-level config require manual review during their owning phases. Canonical plan pricing, credit ledger/lifecycle and provider transitions live in [planCatalog.ts](../../server/src/domain/plans/planCatalog.ts), [quizCredits.ts](../../server/src/utils/quizCredits.ts), and the [plan lifecycle](../../server/src/services/planSubscriptionLifecycleService.ts).

## Feature gates

- Support uses paired server and web build flags. Plan/access checks and current-due versus month-coverage routes are separate policy gates.
- Bulk marks requires its feature flag and institute allowlist. Live score OCR has additional Gemini enablement and approval settings. Sticker research collection has separate enabled/allowlist, consent and retention settings.
- Library uses enabled/allowlist, private assets and retention settings. YouTube has fixture mode and a worker flag. Structured retrieval and Copilot are separately restricted to authorized fixture institutes, with Copilot approved revision scopes.
- Provider and operational references include connection limits, optional Redis, Sentry, WhatsApp/email and storage settings. The [environment registry](evidence/environment-references.csv) records literal references without values.

## Readiness and debt

- An earlier Copilot source state failed a legacy API suite on a refined Zod schema. The later local revision imported successfully. Two fee permission tests still expected 200 and received 403. Resolve the payment findings against reviewed fixtures and rules before using those paths as contract authorities.
- The fresh migration replay and Prisma model differ at five tables. Adopt the [database comparison](DATABASE_MIGRATION_STRATEGY.md) as a baseline review input.
- Auth caching is per process and quiz generation job state is in memory. Keep the observable job contract and define crash/restart semantics before worker ownership moves. Publisher and job side effects need explicit ownership.
- The fresh web check returned 136 diagnostics. Phase 4C reported 135 earlier. Track current diagnostic identities and compare against the reviewed source snapshot in CI.
- Production-like R2, live provider access, actual Heroku settings, mobile device runs, full legacy suite status and full route behavior remain release evidence to collect. [Verification](PROGRESS.md)
