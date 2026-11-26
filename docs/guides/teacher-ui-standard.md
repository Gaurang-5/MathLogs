# Teacher UI Standard

This is the implementation standard for every authenticated MathLogs teacher screen on web and native mobile. It translates Apple-inspired interface principles into MathLogs conventions; it does not ask for a literal copy of Apple products.

## Product character

Teacher workflows should feel calm, immediate, and precise. Preserve the MathLogs black, graphite, gray, and white identity. Prefer clear hierarchy, quiet surfaces, restrained depth, and direct feedback over decorative color or motion.

This standard applies to dashboard, batches, tests, quizzes, students, fees, approvals, settings, billing, support, their detail routes, and their authenticated dialogs, drawers, and sheets. Public, student, onboarding, login, and super-admin experiences are outside its scope.

## Required foundations

### Web

- Use the semantic variables in `client/src/index.css`; do not add a new page-local palette when an existing role fits.
- Keep authenticated routes inside `client/src/components/Layout.tsx` so navigation, page width, safe spacing, and motion remain consistent.
- Build repeated presentation with `client/src/components/teacher-ui/`: `TeacherPage`, `TeacherSection`, `TeacherSurface`, `TeacherButton`, and `TeacherFeedback`.
- Use `client/src/utils/appleDesign.ts` for route motion. Respect `prefers-reduced-motion`, reduced transparency, increased contrast, and visible keyboard focus.
- Give every icon-only control an accessible name. Keep interactive targets at least 44 by 44 CSS pixels or provide an equivalent hit area.

### Native mobile

- Use semantic roles from `mobile/constants/theme.ts`; avoid introducing screen-specific colors for established background, material, text, border, focus, or status roles.
- Use the primitives exported by `mobile/components/ui`, including `Page`, `Surface`, `PressableScale`, `Feedback`, and the existing button and skeleton components.
- Use `TEACHER_TAB_CONTENT_INSET` for scrollable teacher content reached from the tab shell so fixed navigation never covers content.
- Read accessibility preferences through `useAccessibilityPreferences`. Reduce or remove large, springy, or staggered motion when reduced motion is enabled, and provide an opaque fallback when reduced transparency is enabled.
- Give icon actions explicit `accessibilityRole` and `accessibilityLabel` values. Touch targets must be at least 44 by 44 points or use an equivalent hit area.

#### Teacher dashboard and navigation

- The approved native themes are Blue Ash for light mode and Midnight for dark mode, using the shared semantic tokens. Keep the Platinum accents and avoid adding green to the light background.
- Home uses `TeacherPage` with `headerLayout="compact"`: date and a compact title share one toolbar with search, privacy, and profile. Use `compactTitle` for shorter visible copy on narrow screens or with larger text, retaining the full accessible heading. Keep 44-point controls and scalable text; do not add a separate oversized heading row.
- Use the stacked header on pages that need a full-width title. Compact and stacked headers use a small top inset inside the safe area. Do not add a second automatic scroll inset below the safe area.
- Keep dashboard search behind a named header icon beside the privacy control. Open it in a dismissible, keyboard-aware sheet. Search states must distinguish loading, no matches, and request failure; only show navigation affordances when a real destination exists.
- Use `ProfileAvatar` for the institute logo, falling back to local teacher initials if the logo is missing or fails to load. Do not use a MathLogs logo or a third-party avatar service as the profile fallback.
- Fee Pulse is the single fee insight on the home dashboard and uses the dashboard summary. The institute performance chart compares normalized class averages from recorded marks, excluding missing records. Do not average class percentages into an institute score without the underlying weights, or invent historical points.
- Collapse the bento to a vertical layout on small screens or with large accessibility text. Keep card text able to wrap and place financial privacy controls outside masked chart content.
- The Liquid Slide dock contains Home, Batches, Tests, and Fees. Its capsule hugs the tabs with small equal side insets; active labels expand to fit their scaled text. Payment entry is a dashboard action. Use native glass where available, a material fallback elsewhere, and opaque surfaces with reduced transparency.
- Keep dock width, label reveal, and glass selection feedback on a shared UI-thread animation. Tab labels retain their full text width during the reveal, and navigation responds immediately. Reduced motion resolves directly to the selected state.

#### Batch workspaces

- Keep the batch directory focused on finding a class: searchable identity, saved schedule, active roster count, and explicit Open / Paused / Ended registration states. The sum of batch counts is active enrollments, not unique students.
- Batch detail opens directly to the searchable student roster. Do not add separate batch Overview or Tests tabs. Place QR, exports, stickers, invitations, registration, fee setup, and settings in a named bottom sheet with equal-sized two-column action tiles. Use a single column with expanding height for large accessibility text.
- Use a virtualized student roster. Tap a student to open their profile with real contact details, enrollment information, fees, and performance. Keep edit, contact, and payment actions inside the profile rather than repeating several small icon buttons on every row.
- Performance uses tests and recorded marks returned for that batch. Exclude missing and invalid marks, retain valid zero scores, show recorded-mark coverage, and deduplicate shared tests. An unrecorded mark does not establish absence.
- Respect explicit fee decisions and installment assignments. Never derive batch revenue from unscoped legacy student payments. Month coverage and current-due fees have separate setup and action flows.
- Roster fee status follows the web's per-fee information: each assigned installment has its name and Received, Part paid, or Pending state with the remaining amount; month coverage shows received months over the confirmed coverage window, pending months, and the current month's status. Match coverage allocations to the active enrollment, exclude voided payments, and do not invent a monthly rupee balance. Missing data and pending setup must remain explicit rather than appearing paid.
- Publish each roster fee status independently. Use the batch response immediately when sufficient, bound supplementary lookups and their waiting time, distinguish loading from offline/error states, and allow retries from the roster. Never hold all student rows behind the slowest lookup or display a partial collection percentage as complete.
- Batch payment actions select applicable installments from that batch. Keep new custom invoices in the Fees workspace while the invoice endpoint assigns them through the student's original batch rather than an explicit enrollment.
- Invitations require a review of the recipient and fee choice before sending. Keep the reviewed amount snapshot, prevent duplicate submits, and describe successful WhatsApp submission as queued delivery.
- Batch detail is outside the tab shell: protect the route, use normal safe-area spacing, and do not reserve space for a dock that is absent there.

## Interaction and motion

- Feedback begins on press-down; do not delay state changes to wait for an animation.
- Prefer short, critically damped transitions. Avoid decorative looping motion and long list staggers in teacher work screens.
- Entry and exit should be spatially related and symmetric. Gesture-driven transitions must be interruptible.
- Haptics are for meaningful selection, success, warning, or failure—not ordinary card taps.
- Errors should be specific and near the affected control. Long operations expose progress; meaningful success exposes completion feedback.

## Layout and materials

- Use the system font and the shared type scale. Preserve text scaling and allow labels to wrap rather than clipping them.
- Keep one clear page heading and group related content into named sections.
- Use translucency for floating navigation, toolbars, or sheets when it explains hierarchy. Avoid stacking translucent foreground surfaces and always retain an opaque fallback.
- Use responsive content gutters and shared radius/elevation roles. Controls, cards, and sheets should not all have the same visual weight.
- Web layouts must work at phone, tablet/laptop, and wide desktop sizes without horizontal scrolling or navigation overlap. Native layouts must account for safe areas and the keyboard.

## Overlays

Dialogs, drawers, and sheets must have a clear title and dismissal path. Web overlays require dialog semantics, logical focus entry, Escape dismissal where appropriate, and focus restoration. Mobile overlays require named close controls, safe-area spacing, keyboard avoidance for forms, and a presentation direction related to the initiating action.

Use the shared `ProUpgradeProvider` and `ProUpgradeSheet` for Basic-to-Pro gates on mobile. The sheet must identify the attempted feature, compare Basic and Pro capabilities, keep student addition available on Basic, and offer a clear Upgrade to Pro action. Server-side `PRO_PLAN_REQUIRED` responses must open the same sheet rather than a separate alert.

## Change checklist

Before completing a teacher-facing UI change:

- Reuse the existing semantic token and primitive before creating a new one.
- Confirm the screen remains inside the authenticated teacher shell.
- Check phone, tablet/laptop, and desktop layout where the platform applies.
- Confirm fixed navigation does not hide content and overlays remain usable with the keyboard open.
- Check keyboard focus, screen-reader names, contrast, 44-point targets, reduced motion, and reduced transparency.
- Preserve the existing workflow, permissions, API behavior, and meaningful error text.
- Run focused tests for changed behavior, the client build for web changes, and `npx tsc --noEmit` from `mobile/` for native changes.

When a new reusable pattern is genuinely required, add it to the shared token or primitive layer and update this guide in the same change.
