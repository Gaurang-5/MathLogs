# Payment Recovery Bridge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Authenticate recovery-portal teachers with MathLogs OTP, load institute-scoped fee and engagement data, and recover verified payment failures or probable abandoned checkouts through bounded WhatsApp and voice actions.

**Architecture:** MathLogs remains the identity and data authority. It stores normalized recovery signals and exposes a scoped bootstrap API; the recovery backend owns HttpOnly portal sessions and translates MathLogs responses into the dashboard model.

**Tech Stack:** Express 5, Prisma/PostgreSQL, React 19, Vite, Node HTTP server, Razorpay Checkout/webhooks, Bolna API.

**Spec:** `docs/superpowers/specs/2026-09-05-payment-recovery-bridge-design.md`

## Global Constraints

- Reuse MathLogs mobile WhatsApp OTP and account-selection flows.
- Keep MathLogs bearer and refresh tokens in a backend session, never browser storage.
- Treat checkout dismissal as probable abandonment with a ten-minute grace period.
- Count recovery only after verified Razorpay success.
- Deduplicate provider and client signals and stop outreach after success.
- Preserve unrelated changes in the primary MathLogs checkout.

---

### Task 1: Persist and normalize MathLogs payment recovery signals

**Files:**
- Modify: `server/prisma/schema.prisma`
- Create: `server/prisma/migrations/20260905020000_billing_recovery_signals/migration.sql`
- Create: `server/src/services/billingRecoveryService.ts`
- Create: `server/tests/billingRecoveryService.test.ts`

**Interfaces:**
- Produces: `recordBillingRecoverySignal(input, prismaLike)`, `resolveBillingRecoverySignals(input, prismaLike)`, and `decideBillingRecoveryAction(signal, now)`.

- [ ] Write tests proving duplicate keys collapse, dismissals wait ten minutes, verified failures are immediately eligible, and resolved cases stop.
- [ ] Run `cd server && JWT_SECRET=test-secret NODE_ENV=test npx tsx --test tests/billingRecoveryService.test.ts` and confirm the missing module failure.
- [ ] Add the Prisma model, SQL migration, and minimal service implementation.
- [ ] Rerun the focused test and confirm it passes.
- [ ] Commit the model and service.

### Task 2: Expose authenticated signals and recovery bootstrap

**Files:**
- Create: `server/src/controllers/recoveryIntegrationController.ts`
- Modify: `server/src/routes/api.ts`
- Modify: `server/src/controllers/billingWebhookController.ts`
- Modify: `server/src/controllers/billingController.ts`
- Create: `server/tests/recoveryIntegrationController.test.ts`

**Interfaces:**
- Consumes: Task 1 service functions.
- Produces: `POST /api/integrations/recovery/signals` and `GET /api/integrations/recovery/bootstrap`.

- [ ] Write controller tests showing institute scoping, payload validation, normalized fee/engagement output, duplicate signal handling, and success resolution.
- [ ] Run the focused controller test and confirm it fails because the controller is absent.
- [ ] Implement the controller and authenticated routes; include active students, balances, recent payments, test/quiz participation, billing cases, and institute identity.
- [ ] Record verified failure events in the existing Razorpay webhook and resolve signals in both webhook and synchronous verification paths.
- [ ] Run focused tests and `cd server && npm run build`.
- [ ] Commit the authenticated MathLogs API.

### Task 3: Instrument MathLogs Checkout without changing teacher styling

**Files:**
- Modify: `client/src/pages/Billing.tsx`
- Create: `client/src/features/billing/recoverySignals.ts`
- Create: `client/src/features/billing/recoverySignals.test.ts`

**Interfaces:**
- Produces: `reportCheckoutDismissed(session)` and `reportClientPaymentFailed(session, result)`.

- [ ] Write tests for the exact authenticated signal payloads and ignored sessions without an order or subscription identifier.
- [ ] Run the focused client test and confirm the helper is missing.
- [ ] Implement the helper and connect every Billing checkout `ondismiss` and `payment.failed` handler while preserving existing UI classes and copy.
- [ ] Run the focused tests and `cd client && npm run build`.
- [ ] Commit checkout instrumentation.

### Task 4: Add secure OTP sessions to the recovery backend

**Files (MathLogs-Recovery repository):**
- Create: `server/mathlogsClient.mjs`
- Create: `server/portalSessions.mjs`
- Create: `server/mathlogsClient.test.mjs`
- Create: `server/portalSessions.test.mjs`
- Modify: `server.mjs`
- Modify: `.env.webhook.example`

**Interfaces:**
- Produces: `/api/mathlogs/auth/send-otp`, `/verify-otp`, `/select-account`, `/session`, `/logout`, and `/bootstrap` on localhost port 8788.

- [ ] Write tests for upstream request paths, account-selection challenges, cookie creation, expiry, logout, and redaction of MathLogs tokens.
- [ ] Run the focused Vitest files and confirm the missing modules fail.
- [ ] Implement the API client and bounded in-memory session store with random opaque IDs and HttpOnly SameSite=Lax cookies.
- [ ] Add dashboard routes with strict localhost origin checks and upstream error normalization.
- [ ] Run all recovery backend tests.
- [ ] Commit the secure bridge.

### Task 5: Replace synthetic portal data after OTP login

**Files (MathLogs-Recovery repository):**
- Create: `src/domain/mathlogsAdapter.ts`
- Create: `src/domain/mathlogsAdapter.test.ts`
- Create: `src/pages/Login.tsx`
- Modify: `src/App.tsx`
- Modify: `src/styles.css`

**Interfaces:**
- Consumes: Task 4 session/bootstrap endpoints.
- Produces: authenticated OTP/account-selection UI and `adaptMathLogsBootstrap(payload)`.

- [ ] Write adapter tests for fee totals, parent contact, assessment participation, recovery case grace state, and invalid payload rejection.
- [ ] Run the focused test and confirm the adapter is absent.
- [ ] Implement the adapter and OTP login states.
- [ ] Load live bootstrap data after login, show a clear MathLogs connection status, and retain explicit demo fallback for provider demos.
- [ ] Add payment-recovery case cards with WhatsApp-first and Bolna escalation gates using existing dashboard components.
- [ ] Run all portal tests and production build.
- [ ] Commit the portal integration.

### Task 6: End-to-end verification and operator guide

**Files:**
- Modify: `MathLogs-Recovery/README.md`

**Interfaces:**
- Consumes: all prior endpoints and UI.
- Produces: reproducible local and deployed setup instructions.

- [ ] Document environment values, MathLogs and recovery startup commands, Razorpay webhook events, OTP prerequisites, and the failure/abandonment demo script.
- [ ] Run MathLogs server tests/build, MathLogs client build, recovery tests/build, and both health checks.
- [ ] Verify one dismissed checkout stays gated, one `payment.failed` case becomes eligible, and one paid event closes outreach using test fixtures.
- [ ] Commit documentation and verification fixes.
