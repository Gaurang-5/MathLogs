# MathLogs Payment Recovery Bridge Design

## Objective

Connect the MathLogs Recovery portal to a teacher's real MathLogs account through the existing mobile WhatsApp OTP flow, surface only the data needed for recovery, and create bounded recovery cases for verified Razorpay failures and probable checkout abandonment.

## Authentication and tenancy

The recovery backend proxies MathLogs `send-mobile-otp`, `verify-mobile-otp`, and `select-account`. MathLogs access and refresh tokens stay in a server-side session identified by an HttpOnly cookie. Every bootstrap and signal request is scoped by the authenticated token's `instituteId`. The browser never receives database credentials or a MathLogs bearer token.

## MathLogs recovery API

MathLogs exposes an authenticated bootstrap endpoint containing institute identity, active students, parent contact, batch, fee balance and payment history, recent test and quiz participation, and billing-recovery cases. Phone numbers are returned only for teacher-authorized recovery actions.

Billing checkout emits two authenticated client signals: `CHECKOUT_DISMISSED` and `CLIENT_PAYMENT_FAILED`. MathLogs stores them in `BillingRecoverySignal`, keyed by a deduplication key. The existing verified Razorpay webhook records `WEBHOOK_PAYMENT_FAILED` and resolves open signals after `payment.captured`, `order.paid`, or successful server verification.

## Agent policy

A client dismissal is a probable abandonment, not a confirmed failure. It remains in a ten-minute grace state before outreach. A verified `payment.failed` event may proceed immediately. Before any recovery action, the portal refreshes MathLogs data and stops if the payment is completed, the balance is zero, the recipient opted out, a dispute exists, the number is invalid, the attempt limit is reached, or the calling window is closed.

The first intervention is a WhatsApp recovery link. If the case remains unpaid for 24 hours, the teacher may queue the existing Hinglish Bolna agent. Recovery is counted only after a verified Razorpay success event. Every signal and decision is shown in the audit trail.

## Portal behavior

Logged-out users see phone entry, OTP entry, and account selection. Logged-in users see live MathLogs coaching-fee data and payment recovery cases; synthetic data remains available only through an explicit demo fallback. Payment failure cases show their source, grace deadline, verified state, amount at risk, intervention eligibility, and stopping reason.

## Failure handling

OTP errors, expired account-selection challenges, MathLogs API downtime, stale sessions, duplicate Razorpay delivery, and delayed authorization produce bounded error states. A stale portal session returns to login. Duplicate signals do not create duplicate cases. Success events close cases before another action is allowed.

## Configuration

The recovery backend requires `MATHLOGS_API_BASE_URL`, a random `RECOVERY_SESSION_SECRET`, and the existing Bolna and Razorpay settings. Production uses HTTPS and secure cookies. Localhost uses HttpOnly SameSite=Lax cookies without the Secure flag.

## Non-goals

The MVP does not copy the full MathLogs database, train a predictive model, automatically place calls without a teacher action, or classify a checkout dismissal as a failed payment before the grace and provider checks.
