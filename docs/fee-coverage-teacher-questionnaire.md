# Flexible Fee Coverage: Teacher Discussion Questionnaire

## Current Working Interpretation

The proposed workflow is:

1. The teacher selects a student.
2. The teacher enters an amount that has already been received.
3. The teacher chooses the starting month.
4. The teacher chooses how many months the payment covers.
5. The system records the payment and marks those months as covered.

Example: the teacher receives ₹500 and selects three months. ₹500 is the total payment for all three months, not ₹500 per month. If the usual fee would have been ₹1,200, the remaining ₹700 is waived and must not appear as an unpaid balance.

There are no predefined Monthly, Quarterly, Half-Yearly, or Yearly rates. Parents do not select a plan.

> **Important limitation:** If the teacher decides the fee only when receiving money, the system cannot calculate a future monetary “Currently Due” amount. It can identify expired coverage or a renewal follow-up, but it cannot know the rupee amount until the teacher enters one.

## Five Blocking Decisions

Answer these before implementation planning:

- [ ] When coverage expires, does the student automatically become **Renewal due**?
- [ ] Are overlapping covered months blocked, allowed after a warning, or always allowed?
- [ ] Are split/partial payments required, or is every entry a completed negotiated payment?
- [ ] What happens to existing balances, installments, and payment history during migration?
- [ ] Can parents continue paying online when no amount has been predefined?

## 1. Basic Payment Flow

- [ ] Is every amount entered money already received, rather than an invoice to collect later?
        already recieved
- [ ] Is the entered amount always the total for all selected months?
        yes
- [ ] Must every tuition payment have a coverage period?
- [ ] Can the teacher record payments without coverage months for admission, books, tests, transport, or other charges?
- [ ] Should the teacher select a starting month plus number of months, or exact From and To months?
- [ ] Should coverage always use complete calendar months?
- [ ] Can coverage start or end in the middle of a month?
- [ ] What is the maximum number of months one payment can cover?
- [ ] Can one payment cover months across academic years?
- [ ] Should the default starting month be the current month or the first uncovered month?

## 2. Meaning of Covered

- [ ] Does covered mean that no more tuition money can be demanded for those months?
- [ ] Can the teacher later add another tuition payment for an already covered month?
- [ ] Can separate non-tuition charges still be collected during covered months?
- [ ] Does one payment cover all fee categories or only tuition?
- [ ] If a student changes batches, does existing coverage continue?
- [ ] If a student temporarily stops attending, does coverage continue or pause?
- [ ] Does coverage belong to the student, the batch, or a specific fee category?

## 3. Overlapping Coverage

- [ ] If selected months are already covered, should the system block the payment, warn but allow it, or automatically begin after existing coverage?
- [ ] If only part of the selected period overlaps, should the entire transaction be blocked?
- [ ] Can two separate payments intentionally cover the same month?
- [ ] If overlap is allowed, should both payments appear in reports?
- [ ] Should covered months be highlighted before the teacher confirms payment?

Example: January through March is already covered. The teacher selects March through May. Should the system reject it, warn about March, or change the new coverage to April through June?

## 4. Gaps and Backdated Payments

- [ ] Can the teacher leave uncovered gaps, such as January covered, February skipped, and March covered?
- [ ] Can the teacher record a payment for past months?
- [ ] How far back may a payment be entered?
- [ ] Can the teacher record payment for future months?
- [ ] Can a future period be covered when earlier months remain uncovered?
- [ ] Should the system warn about earlier uncovered months?
- [ ] Should parents see gaps in their coverage history?

## 5. Renewal and Due Status

- [ ] When coverage expires, should the student automatically become **Fee renewal due**?
- [ ] When the future amount is unknown, should the UI show **Renewal due—amount not set**, **Coverage expired**, or nothing?
- [ ] On what date does renewal become due: the first day after coverage, the start of the next calendar month, or a teacher-selected date?
- [ ] Should renewal status be calculated at query time without a cron job?
- [ ] Should students with no payment history appear as **Plan not started**, **Renewal due**, or neither?
- [ ] Should newly enrolled students receive a grace period?
- [ ] Can a teacher manually mark a student as **No fee expected**?
- [ ] Should inactive and departed students be excluded from renewal lists?
- [ ] Should renewal status be independent of the amount previously received?

## 6. Defaulters and Reminders

- [ ] Is a student whose coverage expired a defaulter even though no rupee amount is known?
- [ ] Should **Defaulters** be renamed to **Fee follow-ups** or **Coverage expired**?
- [ ] Should reports show no monetary amount, the last amount paid, an expected amount entered by the teacher, or only uncovered months?
- [ ] When should reminders begin?
- [ ] How often should reminders repeat?
- [ ] Should the teacher approve reminders before they are sent?
- [ ] Can reminders be disabled for financially struggling students?
- [ ] Should reminders stop immediately after new coverage is recorded?
- [ ] What should a WhatsApp reminder say when the next fee amount is unknown?
- [ ] Should parents receive reminders for gaps in past coverage?
- [ ] Should reminders go to parents, the teacher dashboard, or both?

## 7. WhatsApp Notifications

- [ ] Should a receipt message be sent after every recorded payment?
- [ ] Should the receipt include the amount, payment date, covered months, next renewal date, and payment method?
- [ ] Should parents receive a message when a payment is edited or deleted?
- [ ] Should parents receive a message before coverage expires?
- [ ] Should there be one reminder before expiry and another after expiry?
- [ ] Should messages be skipped when no WhatsApp number is available?
- [ ] Should failed messages be retried through the existing queue?
- [ ] Can the teacher record a payment without sending WhatsApp?
- [ ] Confirm that publishing batch fee options and broadcasting discounts are removed from scope.

## 8. Partial and Split Payments

- [ ] Can a negotiated amount be paid in multiple transactions, such as ₹300 today and ₹200 next week?
- [ ] If yes, when do the months become covered: after the first payment or only after the agreed amount is fully paid?
- [ ] If rates are not predefined, how does the system know the agreed total for a split payment?
- [ ] Should the teacher create an agreed amount first and then record payments against it?
- [ ] Can multiple payment methods be used for one covered period?
- [ ] Can one transaction cover different non-consecutive ranges?

Choose one product model:

- [ ] **Simple payment model:** Every entry is a completed payment and immediately covers its selected months.
- [ ] **Agreement model:** The teacher sets a negotiated charge first, then records one or more payments against it.

## 9. Corrections, Cancellation, and Deletion

- [ ] Can the teacher edit the amount after saving?
- [ ] Can the teacher change the covered months after saving?
- [ ] Can a payment be edited after a WhatsApp receipt has been sent?
- [ ] Should edits preserve an audit trail with old and new values?
- [ ] Can the teacher delete a payment?
- [ ] Should deleting a payment reopen its covered months?
- [ ] Should deletion automatically reverse its effect on reports?
- [ ] Must the teacher provide a reason for editing or deleting?
- [ ] Can only the teacher who recorded a payment change it?
- [ ] Can institute admins modify another teacher's payment?

## 10. Refunds and Reversals

- [ ] Can money be refunded?
- [ ] Can refunds be full or partial?
- [ ] Does a full refund remove coverage for all associated months?
- [ ] After a partial refund, do the months remain covered?
- [ ] Can coverage be shortened instead of issuing a cash refund?
- [ ] Should refunds create separate reversal records instead of changing original payments?
- [ ] Should parents receive refund confirmations?
- [ ] Should reports show gross collection, refunds, and net collection separately?

## 11. Waivers and Concessions

- [ ] Is the difference between the usual fee and received amount intentionally not stored?
- [ ] Should the teacher be able to record that a concession was given?
- [ ] Should a concession reason be optional or required?
- [ ] Should parents see concession information?
- [ ] Should reports show how much was waived?
- [ ] If waived value must be reported, where does the normal reference amount come from?
- [ ] Can a student receive complete fee exemption for selected months?
- [ ] Should ₹0 coverage be allowed?
- [ ] If ₹0 coverage is allowed, should it require a reason or administrative approval?

## 12. Parent-Facing Experience

- [ ] Should parents see payment receipts, covered months, coverage expiry, uncovered months, and renewal status?
- [ ] Should parents see any amount due when the teacher has not set one?
- [ ] Can parents pay online without first receiving a teacher-defined amount?
- [ ] If online payment remains available, what amount may a parent enter?
- [ ] Can parents choose which months an online payment covers?
- [ ] Would parent month selection contradict the teacher-controlled workflow?
- [ ] Should online payment be disabled until the teacher creates an agreed charge?
- [ ] Should parents ever see the institute's usual fee as a reference?
- [ ] Confirm that parents never select Monthly, Quarterly, Half-Yearly, or Yearly plans.

## 13. Payment Allocation

- [ ] Should a payment be linked directly to its selected coverage months?
- [ ] If old unpaid installments exist, should new payments settle them, ignore them, or require the teacher to choose?
- [ ] Should payments be allocated to the oldest uncovered month first?
- [ ] Can the teacher override automatic allocation?
- [ ] Should one payment covering three months appear as one payment with a range or three month allocations under one payment?
- [ ] For month-by-month reporting, how should ₹500 covering three months be allocated: entirely on the payment date, divided equally, or manually allocated?
- [ ] For accounting, should revenue be reported on the collection date or spread across covered months?

## 14. Existing Data Migration

- [ ] What happens to current batch-level `FeeInstallment` records?
- [ ] What happens to current student balances?
- [ ] Should historical installments remain visible but read-only?
- [ ] Should existing payments retain their current installment links?
- [ ] Should existing students start with inferred coverage, no coverage history, or manually entered opening coverage?
- [ ] Can covered months be inferred reliably from old data?
- [ ] Should teachers complete a one-time setup for every active student?
- [ ] Should old balance-based reminders be disabled during migration?
- [ ] Must old and new fee models operate simultaneously during rollout?
- [ ] Is rollback required?

## 15. Batch Configuration

- [ ] Does a batch need any fee amount when rates are not predefined?
- [ ] Should `Batch.feeAmount` remain only as an optional reference?
- [ ] Can teachers configure suggested amounts without making them mandatory?
- [ ] Should 1, 3, 6, and 12 months appear as quick buttons?
- [ ] Can the teacher enter any number of months?
- [ ] Should each batch have a default coverage length?
- [ ] Can fee rules differ between batches?
- [ ] Should the workflow support students who are not assigned to a batch?

## 16. Dates and Month Boundaries

- [ ] Does January always mean January 1 through January 31, regardless of payment date?
- [ ] If coverage starts in February for three months, does it cover February, March, and April?
- [ ] Should calendar-month handling automatically account for February and leap years?
- [ ] Which institute timezone determines coverage expiry?
- [ ] If payment is recorded from another timezone, which payment date applies?
- [ ] Should teachers select an academic month label or an exact date?
- [ ] Should month selection include previous and future academic years?
- [ ] How should a range crossing years, such as December through February, be displayed?
- [ ] Can coverage start before the student's enrollment date?

## 17. Reports and Dashboard

- [ ] Which dashboard figures matter: total collected, currently covered students, expiring soon, expired, or never covered?
- [ ] Should **Total Plan Fee** be removed entirely?
- [ ] Should **Currently Due** be replaced because no monetary due exists?
- [ ] If retained, should **Currently Due** include only explicit unpaid charges created by a teacher?
- [ ] Should reports separate amount collected from coverage status?
- [ ] Should teachers filter reports by coverage month?
- [ ] Should the full payment-and-coverage timeline be visible for each student?
- [ ] Should reports calculate average negotiated fee per covered month?
- [ ] Should reports identify unusually large concessions?
- [ ] Is concession reporting acceptable from a privacy perspective?
- [ ] Should exports contain coverage start and end months?

## 18. Collection UI

- [ ] Confirm this flow: select student, enter amount received, select starting month, select number of months, select payment method, review, and confirm.
- [ ] Should existing covered months be shown before confirmation?
- [ ] Should the first uncovered month be suggested?
- [ ] Should the UI warn about gaps and overlaps?
- [ ] Can the teacher add a note?
- [ ] Should the system generate a receipt number?
- [ ] Is payment method required: Cash, UPI, Bank, Card, or Other?
- [ ] Should receipt-image scanning remain supported?
- [ ] If scanning finds only the amount, must the teacher still select coverage months?
- [ ] Should the same workflow be available from both the batch student table and Quick Fee modal?

## 19. Permissions and Auditability

- [ ] Which roles may record payments?
- [ ] Which roles may grant free coverage or unusually low negotiated amounts?
- [ ] Is approval required above a concession threshold?
- [ ] Without a reference rate, how would a concession threshold be calculated?
- [ ] Should every creation, edit, deletion, refund, and coverage change be logged?
- [ ] Should audit logs include teacher, timestamp, old values, new values, and reason?
- [ ] Can superadmins view negotiated student fees?
- [ ] How long must financial records be retained?

## 20. Duplicate Submission and Technical Failures

- [ ] What should happen if the teacher presses Save twice?
- [ ] Confirm that each collection uses an idempotency key so only one payment is created.
- [ ] If payment saves but WhatsApp fails, should the payment remain successful? Recommended: yes.
- [ ] If coverage creation fails, should the payment also fail atomically? Recommended: yes.
- [ ] If the network disconnects after saving, how does the teacher confirm whether it succeeded?
- [ ] Should the generated receipt appear immediately after success?
- [ ] Can two teachers collect payment for the same student simultaneously?
- [ ] Should overlapping concurrent collections be serialized or rejected?
- [ ] Should amounts be stored as integer paise instead of floating-point rupees to prevent rounding errors?

## Recommended Answer Key for v1

These are product recommendations, not confirmed teacher decisions. Each answer intentionally favors a small, auditable first release that does not invent debt when the fee amount is unknown.

### Five Blocking Decisions

- **Renewal:** Yes; mark the student **Renewal due—amount not set** on the first calendar day after coverage ends.
- **Overlaps:** Block tuition coverage overlaps and show the conflicting months before saving.
- **Split payments:** Do not support them in v1; each saved entry is a completed negotiated payment.
- **Migration:** Preserve all old records as read-only history and require teachers to set opening coverage only for active students.
- **Parent payments:** Disable parent-entered online amounts until a later teacher-created payment-request feature exists.

### 1. Basic Payment Flow

- **Received money:** Yes; this flow records money already received and never creates an unpaid invoice.
- **Amount meaning:** The entered amount is the total for the complete selected coverage period.
- **Coverage requirement:** Require coverage for tuition payments; allow a separate **Other charge** type without month coverage.
- **Other charges:** Support admission, books, tests, transport, and other charges without changing tuition coverage.
- **Date input:** Let the teacher select a starting month and number of months, then show the calculated ending month.
- **Month unit:** Use complete calendar months only in v1.
- **Partial months:** Do not support mid-month coverage in v1.
- **Maximum duration:** Allow 1–24 months per tuition payment.
- **Cross-year coverage:** Allow coverage to cross calendar and academic years.
- **Default:** Preselect the first uncovered month, falling back to the current month when no history exists.

### 2. Meaning of Covered

- **Finality:** A covered tuition month has no remaining tuition balance.
- **Additional tuition:** Block another tuition payment for a covered month unless the original transaction is reversed.
- **Non-tuition charges:** Allow separate non-tuition charges during covered months.
- **Category:** Coverage applies only to tuition in v1.
- **Batch change:** Preserve past coverage but start new coverage tracking for the new batch from its effective month.
- **Attendance pause:** Coverage does not pause automatically; corrections require an explicit reversal and replacement.
- **Ownership:** Coverage belongs to the student and batch combination.

### 3. Overlapping Coverage

- **Full overlap:** Block the transaction and list the already covered months.
- **Partial overlap:** Block the whole transaction rather than silently changing teacher-entered dates.
- **Duplicate coverage:** Do not allow two active tuition payments to cover the same student, batch, and month.
- **Reporting:** Reversed records remain in audit reports but do not count toward active coverage or net collection.
- **Preview:** Show a month-by-month coverage preview before confirmation.

### 4. Gaps and Backdated Payments

- **Gaps:** Allow gaps after a warning because teachers may intentionally waive or skip periods.
- **Past payments:** Allow authorized teachers to record backdated payments.
- **Backdate limit:** Allow dates within the current academic year; older entries require an institute admin.
- **Future months:** Allow advance payment for future months.
- **Future with gaps:** Allow it after clearly warning about earlier uncovered months.
- **Gap warning:** Show the uncovered months but never invent an amount due.
- **Parent visibility:** Show factual covered and uncovered months without labeling the parent a monetary defaulter.

### 5. Renewal and Due Status

- **Expiry behavior:** Automatically show **Renewal due—amount not set** after coverage expires.
- **Label:** Use **Renewal due—amount not set**, not **Currently Due ₹0**.
- **Renewal date:** Use the first calendar day following the final covered month.
- **Calculation:** Calculate renewal status at query time so it cannot become stale.
- **No history:** Show **Fee coverage not started** for approved students with no tuition coverage record.
- **Grace period:** Do not add an automatic grace period in v1; allow reminders to be snoozed instead.
- **No fee expected:** Allow an admin-audited **Fee exempt until** date with a mandatory reason.
- **Inactive students:** Exclude LEFT, inactive, and non-approved students from renewal queues.
- **Amount independence:** Renewal status depends only on coverage dates, never on the previous amount paid.

### 6. Defaulters and Reminders

- **Defaulter meaning:** Do not call an expired student a monetary defaulter when no amount has been agreed.
- **Terminology:** Rename this new list **Fee follow-ups** and use **Coverage expired** as the status.
- **Report value:** Show coverage end, uncovered months, and last payment; do not display a guessed due amount.
- **Reminder start:** Make the student eligible on the first day after coverage expires.
- **Cadence:** Default to one expiry reminder and then weekly reminders, with institute-level configuration.
- **Approval:** Require teacher confirmation for the first v1 reminder batch rather than sending automatically.
- **Hardship handling:** Allow per-student reminder snooze and fee-exempt-until controls.
- **Stop condition:** Stop reminders immediately when new coverage includes the current month.
- **Message wording:** Ask the parent to contact the institute about renewal and do not mention a rupee amount.
- **Past gaps:** Do not automatically message parents about historical gaps.
- **Teacher visibility:** Show follow-ups on the teacher dashboard and send WhatsApp only when approved.

### 7. WhatsApp Notifications

- **Receipt:** Send one receipt message after every successful payment unless the teacher explicitly turns it off.
- **Receipt content:** Include amount, payment date, covered months, payment method, receipt number, and next renewal month.
- **Corrections:** Send a correction message after a reversal or replacement, not after silent mutation.
- **Pre-expiry notice:** Send an optional reminder seven days before coverage ends.
- **Post-expiry notice:** Send a separate approved reminder after expiry.
- **Missing number:** Save the payment successfully and mark communication as skipped.
- **Retries:** Use the existing WhatsApp queue and retry behavior.
- **Teacher control:** Provide a **Send WhatsApp receipt** checkbox, enabled by default.
- **Old plan broadcast:** Remove frequency-option publishing and discount broadcasts from scope.

### 8. Partial and Split Payments

- **Split payment:** Do not support negotiated balances or partial payments in v1.
- **Coverage activation:** Activate coverage only when the completed payment record is saved.
- **Agreed total:** Do not store an unpaid agreed total in v1.
- **Agreement record:** Defer teacher-created charges and payment requests to a later version.
- **Payment methods:** Store exactly one payment method per v1 transaction.
- **Non-consecutive ranges:** Require separate transactions for non-consecutive coverage ranges.
- **Model choice:** Use the simple payment model for v1.

### 9. Corrections, Cancellation, and Deletion

- **Amount edits:** Do not edit posted financial records; reverse and replace them.
- **Coverage edits:** Reverse and replace a transaction to change its months.
- **Sent receipt:** Keep the original record and send a correction receipt after reversal.
- **Audit:** Preserve the original, reversal, replacement, actor, timestamp, and reason.
- **Deletion:** Do not hard-delete posted payments.
- **Reopening months:** A completed reversal removes active coverage from the reversed transaction.
- **Reports:** Recalculate coverage and net collection immediately from active records and reversals.
- **Reason:** Require a reason for every reversal.
- **Recorder permission:** Teachers may reverse their own same-day entries; admins may reverse any authorized entry.
- **Admin correction:** Allow institute admins to correct teacher entries with a full audit trail.

### 10. Refunds and Reversals

- **Refund support:** Support full refunds in v1 and defer partial refunds unless already required operationally.
- **Full versus partial:** Represent every refund as a separate linked reversal record.
- **Coverage removal:** A full refund removes all active coverage supplied by that payment.
- **Partial refund:** If added later, require an explicit decision about which months remain covered.
- **Shortening coverage:** Do not silently shorten coverage; reverse and create a replacement payment.
- **Record model:** Never overwrite the original financial record.
- **Parent notice:** Send a refund confirmation when WhatsApp is available.
- **Reporting:** Show gross collection, refunds, and net collection separately.

### 11. Waivers and Concessions

- **Difference:** Do not store an implied waiver because no authoritative normal fee exists.
- **Concession flag:** Allow an optional private note, not a calculated discount.
- **Reason:** Keep the note optional for positive payments and mandatory for ₹0 coverage.
- **Parent view:** Do not expose private hardship or concession notes to parents.
- **Waiver reports:** Do not report a waived amount without a defined reference fee.
- **Reference amount:** Add reference-fee reporting only in a later feature with explicit batch configuration.
- **Full exemption:** Support time-bounded ₹0 coverage through a distinct fee-exemption action.
- **₹0 transaction:** Do not create a fake ₹0 payment; create an audited exemption record.
- **Approval:** Require an institute admin or an authorized teacher role and a reason for exemptions.

### 12. Parent-Facing Experience

- **Visible information:** Show receipts, covered months, coverage end, and renewal status.
- **Unknown due:** Never show a monetary amount when none has been explicitly agreed.
- **Unsolicited online payment:** Disable it in v1 for this model.
- **Parent amount:** Do not let parents type an arbitrary amount.
- **Parent month choice:** Do not expose month selection to parents.
- **Teacher ownership:** Keep all coverage decisions teacher-controlled.
- **Future online flow:** Later, allow online payment only from a teacher-created payment request.
- **Reference rate:** Do not show a usual or reference fee to parents in v1.
- **Frequency picker:** Remove all parent-facing frequency-plan selection.

### 13. Payment Allocation

- **Coverage link:** Link each tuition payment to explicit calendar-month coverage rows.
- **Old installments:** Keep legacy installments separate and read-only; do not auto-settle them with new coverage payments.
- **Automatic allocation:** Default the picker to the first uncovered month but save only the teacher-confirmed months.
- **Override:** Let teachers select a later range after a gap warning.
- **Record shape:** Store one payment plus one coverage row per covered month.
- **Monthly allocation:** Report cash on the collection date; optionally show an equal informational amount per month without using it for accounting.
- **Revenue timing:** Use the actual collection date for cash reports.

### 14. Existing Data Migration

- **Installments:** Preserve existing `FeeInstallment` rows and stop creating new batch-wide tuition installments after cutover.
- **Balances:** Freeze legacy balances for history and exclude them from the new coverage-status calculation.
- **Historical visibility:** Display legacy installments in a clearly labeled read-only section.
- **Payment links:** Preserve all existing `FeePayment` relationships unchanged.
- **Opening coverage:** Require an opening coverage month range for active students when the institute enables the feature.
- **Inference:** Do not infer months from old payment amounts or installment names.
- **One-time setup:** Provide a batch setup screen for teachers to enter opening coverage efficiently.
- **Old reminders:** Disable legacy balance reminders only after the institute completes cutover.
- **Dual operation:** Use an institute-level feature flag; each institute uses either legacy fees or coverage fees, not both for new entries.
- **Rollback:** Allow disabling new entries while preserving all coverage data; never delete migrated history.

### 15. Batch Configuration

- **Required rate:** Do not require a batch fee amount.
- **Legacy `feeAmount`:** Retain it for legacy compatibility but do not use it to calculate coverage debt.
- **Suggested amounts:** Defer suggestions in v1 so they cannot be mistaken for mandatory fees.
- **Quick lengths:** Provide 1, 3, 6, and 12-month buttons plus a custom integer.
- **Custom duration:** Permit any duration from 1 to 24 months.
- **Default duration:** Remember the teacher's last choice rather than enforcing a batch default.
- **Batch differences:** Allow each batch to use the same flexible workflow without fixed rates.
- **No-batch students:** Require a batch for tuition coverage in v1.

### 16. Dates and Month Boundaries

- **Calendar meaning:** Treat each selected month as the complete calendar month.
- **Duration example:** February plus three months covers February, March, and April.
- **Leap years:** Use a calendar-month date library so month lengths and leap years are automatic.
- **Timezone:** Use the institute's configured timezone, falling back to Asia/Kolkata during migration.
- **Payment timestamp:** Store UTC timestamps and render them in the institute timezone.
- **Picker:** Let teachers select a month and year, not an arbitrary day.
- **Year range:** Show the current academic year plus adjacent years.
- **Cross-year display:** Display ranges as `Dec 2026–Feb 2027`.
- **Before enrollment:** Block coverage before the student's batch enrollment month unless an admin overrides it with a reason.

### 17. Reports and Dashboard

- **Primary metrics:** Show amount collected, currently covered, expiring in 30 days, coverage expired, and coverage not started.
- **Total Plan Fee:** Remove it from the new model because no total plan exists.
- **Currently Due:** Replace it with coverage status unless an explicit unpaid charge feature is added later.
- **Explicit charges:** If future charges are added, only their unpaid due amounts may appear as Currently Due.
- **Separation:** Keep cash collection metrics separate from coverage/follow-up status.
- **Filtering:** Support batch, coverage status, coverage month, and teacher filters.
- **Timeline:** Show complete active and reversed payment/coverage history per student.
- **Average:** Show average received per covered month only as an analytical metric.
- **Concession detection:** Do not label concessions without a reference rate.
- **Privacy:** Restrict negotiated payment analytics to authorized institute staff.
- **Exports:** Include payment amount/date/method, coverage start/end, status, and receipt number.

### 18. Collection UI

- **Flow:** Use student → amount received → starting month → number of months → payment method → review → confirm.
- **Existing coverage:** Show a compact coverage timeline before confirmation.
- **Suggested start:** Default to the first uncovered month.
- **Warnings:** Warn on gaps and block overlaps.
- **Note:** Allow an optional internal note.
- **Receipt number:** Generate a unique, institute-scoped receipt number server-side.
- **Payment method:** Require Cash, UPI, Bank Transfer, Card, or Other.
- **Receipt scanning:** Keep scanning and use it only to prefill amount and transaction evidence.
- **Post-scan:** Always require the teacher to confirm student and coverage months.
- **Surfaces:** Reuse the same collection component from Quick Fee and the batch student table.

### 19. Permissions and Auditability

- **Collection role:** Allow authorized institute teachers and admins to record payments for their own institute.
- **Free coverage:** Require admin permission for exemptions; ordinary low positive amounts remain teacher-controlled.
- **Discount approval:** Do not calculate discount thresholds without a reference rate.
- **Threshold basis:** Add thresholds only if a future reference-fee feature is approved.
- **Audit scope:** Audit create, reverse, refund, exemption, coverage change, and WhatsApp outcome.
- **Audit detail:** Store actor, timestamp, reason, old/new references, and request id.
- **Superadmin access:** Permit access only through existing audited support or superadmin authorization.
- **Retention:** Retain financial and audit records according to the institute's legal policy; do not hard-delete them in the application.

### 20. Duplicate Submission and Technical Failures

- **Double click:** Disable the button while saving and return the original result for repeated idempotent requests.
- **Idempotency:** Require a unique client-generated idempotency key for every collection attempt.
- **WhatsApp failure:** Keep the financial transaction successful and surface communication status separately.
- **Atomicity:** Create payment and coverage rows in one serializable database transaction.
- **Network uncertainty:** On retry, retrieve the result using the same idempotency key and show the receipt.
- **Receipt display:** Show the receipt immediately after the database transaction commits.
- **Concurrent teachers:** Allow concurrent attempts but serialize changes for the same student and reject resulting overlaps.
- **Conflict handling:** Return a clear coverage-conflict response with the newly covered months.
- **Money storage:** Store all new monetary values as integer paise, never floating-point rupees.

## Final Notes From the Teacher

Use this section for decisions that do not fit the questions above.

---

---

---
