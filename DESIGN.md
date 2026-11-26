# MathLogs — Android Teacher App Design System

## Purpose and scope

Use this document as the design context for Google Stitch and the subsequent Kotlin/Jetpack Compose implementation. Preserve the existing MathLogs teacher identity. This is a design handoff, not a claim that the proposed Android app or offline features already exist.

MathLogs helps coaching teachers manage batches, students, tests, quizzes, marks, and fees. The experience should feel **calm, immediate, and precise**. Favor readable records, clear hierarchy, quiet surfaces, and direct feedback.

This system covers authenticated teacher screens and their dialogs, sheets, and detail pages. Login, onboarding, public pages, student portals, and super-admin screens retain their own existing designs and are outside this brief.

## Visual identity

- Preserve the **black, graphite, gray, and white** palette.
- Light mode is the primary reference: soft off-white canvas, white surfaces, near-black text, graphite actions.
- Use the existing native dark palette for dark variants. The current web stylesheet is light-only; do not imply dark mode exists across the website.
- Preserve the existing MathLogs logo and spelling. Do not generate a replacement mark.
- The character is Apple-inspired restraint adapted to Android conventions, not a literal iOS interface.
- Use native Android back behavior, system insets, keyboard handling, and accessible controls. Compose/Material components must adopt MathLogs tokens rather than a default purple, blue, or wallpaper-derived palette.
- Avoid decorative gradients, colorful dashboard tiles, excessive glass, neon accents, and ornamental illustrations in work screens. The existing subtle graphite button gradient is acceptable.

## Semantic colors

### Brand and actions

| Role | Value | Intent |
| --- | --- | --- |
| Primary / accent | `#111827` | Main actions and selected emphasis |
| Primary light | `#4B5563` | Supporting graphite |
| Accent hover / alternate | `#1F2937` | Interaction variation |
| Primary dark | `#030712` | Deepest graphite |
| On-primary | `#FFFFFF` | Text/icons on dark actions |
| Existing primary gradient | `#1D1D1F` → `#111827` | Optional subtle button treatment |

### Light theme

| Role | Value |
| --- | --- |
| App background | `#F5F5F7` |
| Card / elevated surface | `#FFFFFF` |
| Native translucent surface | `rgba(255, 255, 255, 0.85)` |
| Native floating material | `rgba(255, 255, 255, 0.78)` |
| Main text | `#1D1D1F` |
| Secondary text token | `#86868B` |
| Muted text token | `#A1A1A6` |
| Border | `rgba(0, 0, 0, 0.08)` |
| Subtle divider | `rgba(0, 0, 0, 0.04)` |
| Focus | `#111827` |
| Scrim | `rgba(0, 0, 0, 0.40)` |

### Dark theme

| Role | Value |
| --- | --- |
| App background | `#0F0F14` |
| Card / surface | `#1C1C1E` |
| Elevated surface | `#2C2C2E` |
| Floating material | `rgba(28, 28, 30, 0.82)` |
| Main text | `#F5F5F7` |
| Secondary text token | `#86868B` |
| Muted text token | `#636366` |
| Border | `rgba(255, 255, 255, 0.15)` |
| Subtle divider | `rgba(255, 255, 255, 0.08)` |
| Focus | `#F5F5F7` |
| Scrim | `rgba(0, 0, 0, 0.65)` |

### Status colors

| Meaning | Color | Soft background |
| --- | --- | --- |
| Success | `#34C759` | `rgba(52, 199, 89, 0.12)` |
| Error | `#FF3B30` | `rgba(255, 59, 48, 0.12)` |
| Warning | `#FFCC00` | `rgba(255, 204, 0, 0.12)` |
| Information | Graphite, adapted to theme | Quiet neutral surface |

Status colors convey meaning, not branding. Pair every status with text or an icon. Use dark text on yellow feedback surfaces rather than yellow body text.

**Contrast rule:** The inherited secondary/muted tokens are not automatically suitable for small readable text. Use main text or a stronger existing neutral when needed to meet contrast requirements; muted colors belong primarily to nonessential decoration and disabled states. Aim for 4.5:1 for normal text and 3:1 for large text and meaningful control boundaries. Maintain clear dark-mode button boundaries.

## Typography

Use the Android system sans-serif. Do not introduce a decorative font or force an Apple-only font. Preserve the native type hierarchy; use `sp` for Android text and allow system font scaling.

| Role | Size / line height | Weight | Tracking |
| --- | --- | --- | --- |
| Page title | 28 / 34 | Bold, 700 | -0.6 |
| Section title | 17 / 23 | Semibold, 600 | -0.2 |
| Body | 15 / 22 | Regular, 400 | 0 |
| Label | 13 / 18 | Semibold, 600 | 0.1 |
| Caption | 11 / 16 | Medium, 500 | 0.2 |

Use captions sparingly for supplementary metadata. Critical amounts, marks, errors, and actions must remain comfortably readable. Let labels wrap instead of truncating essential information. Use aligned/tabular numerals where available for amounts and scores.

## Spacing, shape, and depth

- Spacing scale: **4, 8, 12, 16, 20, 24, 32, 40, 48, 64 dp**.
- Start with 16 dp phone gutters and card padding; use 24–32 dp between major sections.
- Native radius scale: **8, 12, 16, 20, 24 dp**, plus fully rounded pills.
- Common native treatments: 16 dp buttons, 20 dp cards, 24 dp floating navigation. Use 24 dp for Android sheets as an adaptation of the existing radius scale.
- Web reference radii differ slightly: 14 px controls, 20 px cards, 28 px sheets. Preserve family resemblance rather than mechanically mixing web and native units.
- Use subtle 1 dp borders and restrained elevation. Existing native elevation roles are 2, 4, and 8; reserve stronger depth for overlays and meaningful hierarchy.
- Use opacity/blur mainly for floating navigation, toolbars, and sheets. Keep record lists and form content on stable opaque surfaces. Always provide an opaque fallback.
- Existing guidance requires a minimum 44-point hit area; for Android designs use **at least 48 × 48 dp** targets. Standard action height is 48 dp; prominent actions may be 56 dp.
- Account for system bars, gesture navigation, the floating tab bar, and the keyboard. Never let fixed controls cover the final list row or form field.

## Navigation and shell

Preserve the current mobile information architecture:

**Home · Batches · Record fee action · Tests · Fees**

The central graphite circular rupee action opens a payment-entry sheet; it is an action, not a fifth content destination. Keep its meaning accessible with “Record fee payment.” Do not replace it with Scan without a separate navigation decision.

- Floating bottom navigation: softly rounded material surface, restrained border, outlined icons, and visible labels.
- Active destination: stronger text/icon weight and a small monochrome indicator. Never rely on color alone.
- Existing native reference: 68 dp navigation height, 24 dp radius, 12 dp side inset, and a 68 dp central action. Treat these as starting geometry and validate with large text and system insets.
- Scan is a prominent contextual action on test details and a Home quick action.
- Quizzes are reached through relevant teacher actions; Settings is reached through profile/account controls.
- Detail screens have a clear title and Android back navigation. Keep context such as batch and test visible.

## Components

- **Primary button:** graphite, white label, optional leading icon, 16 dp corners. Use one dominant action per task region.
- **Secondary button:** quiet outline or neutral surface with high-contrast text. Destructive actions require explicit wording and appropriate confirmation.
- **Cards:** white/light or charcoal/dark, 20 dp corners, subtle border, minimal shadow. Group related information rather than wrapping every number in its own card.
- **Lists:** clear title, supporting metadata, optional trailing value/status/action, and consistent row alignment. Prefer efficient lists for student and payment records.
- **Search and forms:** persistent labels, clear input boundaries, suitable keyboard, specific inline errors, and preserved values after failure.
- **Status chips:** compact text plus optional icon; restrained tinted backgrounds. Distinguish pending, overdue, recorded, and confirmed states using their actual business meaning.
- **Sheets/dialogs:** clear title, named close action, safe-area padding, keyboard avoidance, and a visible primary action. Confirm before discarding meaningful unsaved work.
- **Charts:** use neutral emphasis with selective semantic color, visible axes/labels, and a text equivalent. Never invent trends or display decorative charts without useful data.
- **Icons:** consistent Lucide-style outline family, generally 24 dp, with stronger weight for selection. Icon-only controls require accessible names.

## Screen coverage

| Screen family | Design intent |
| --- | --- |
| Home | One clear heading, compact summaries, relevant recent activity, and direct actions. Avoid an oversized greeting or marketing hero. |
| Batches and batch details | Searchable batches, readable student lists, test access, and clearly grouped fee information. |
| Student profiles and enrollment | Identity and batch context first; marks and payment history in named sections. Show teacher-confirmed fee applicability when required by the existing flow. |
| Tests and results | Batch, date, maximum marks, progress, missing entries, and readable results. Make scanning and manual entry discoverable. |
| Scan and review | Large camera area, framing guidance, torch/zoom, explicit Capture, then original-image and student/marks review. Save only after teacher confirmation. Keep uncertain readings and unmatched students actionable. |
| Quizzes | Question creation/review, quiz management, submissions, live monitoring where supported, and useful results. Reuse the same components. |
| Fees and quick payment | Strong student identity and batch context, explicit amount, relevant fee coverage, review/confirmation, and payment history. Keep Current Due Based and Month Coverage semantics distinct; do not infer a monthly tariff. |
| Approvals and identity review | Clear pending items, relevant before/after details, and explicit review actions. Do not hide consequential changes behind generic confirmation copy. |
| Settings, billing, and support | Grouped preference/account rows, clear subscription information where supported, help, and sign-out. Preserve existing permissions and destinations. |

Feature descriptions are coverage requirements for design, not permission to invent new API behavior. Use fictional sample records and realistic Indian rupee formatting without embedding actual student data.

## Offline and operation states

Design these states explicitly; implementation support must be verified separately:

- Loading: layout-matched neutral skeletons; progress and cancellation where an operation supports them.
- Empty: concise explanation and one relevant next action.
- Error: specific nearby message, preserved input, and a suitable retry or correction path.
- Offline with cached data: visible offline label and last-updated context.
- Offline without data: explain what is unavailable and what can still be done.
- Local save: “Saved on this device.”
- Pending upload: “Waiting to sync.”
- Server acknowledgement: “Synced.”
- Sync conflict/failure: show the affected record and a review/retry action.

Do not equate a locally queued payment with a server-confirmed payment. Do not show a final receipt or synchronized success prematurely. Offline camera capture does not imply offline handwriting OCR; show “Waiting for connection to read marks” when recognition requires the server.

## Motion and accessibility

- Begin feedback on press-down. Never wait for animation before acknowledging input.
- Use short, damped transitions: roughly 150 ms for small feedback and 250 ms for ordinary transitions. Avoid bounce, long staggers, and looping decoration.
- Use subtle press compression, approximately 0.97 scale, when appropriate. Gesture transitions must remain interruptible and spatially coherent.
- Honor reduced motion; remove nonessential movement. Honor reduced transparency with opaque materials.
- Haptics are for meaningful selection, success, warning, or failure, not every card tap.
- Preserve TalkBack order, explicit action names, scalable text, visible focus, accessible touch areas, and non-color status cues.

## Instructions for Stitch

1. Keep this monochrome MathLogs theme throughout every generated screen. Do not reuse the earlier proposed blue-accent direction.
2. Start with light-mode Home, Batch Details, Test Details, Scan, Review Marks, and Record Fee screens. Then extend the same components to the other screen families.
3. Show complete task flows, including errors and offline states, rather than only attractive populated screens.
4. Include a component/reference screen with colors, type, buttons, fields, cards, navigation, status chips, and sheets.
5. Produce dark variants using the supplied native palette, not an independently invented theme.
6. Use Android phone proportions; include larger-text and compact-screen variants. Adapt tablet layouts without stretching phone content across the full width.
7. Keep design output suitable for implementation in Kotlin/Jetpack Compose. A visual prototype or generated web export is not the completed native app.

## Repository provenance

Prepared from the current working tree on 2026-10-21. Existing documented teacher standards take precedence over incidental styling in individual screens.

- `docs/guides/teacher-ui-standard.md` — product character, scope, accessibility, materials, interaction rules.
- `mobile/constants/theme.ts` — native colors, typography, spacing, radii, touch targets, elevation, motion.
- `client/src/index.css` — current light web palette and teacher semantic roles.
- `mobile/components/ui/Surface.tsx` — shared card/material treatment.
- `mobile/components/ui/index.tsx` — existing button appearance and sizing.
- `mobile/app/(tabs)/_layout.tsx` — current navigation and central fee action.
- Existing assets: `client/public/logo-64.webp` and `mobile/assets/images/icon.png`; use supplied originals when preparing the design project.

Android-specific adaptations in this document include 48 dp minimum targets, Compose token mapping, contrast safeguards, and proposed offline-state presentations. They do not change repository runtime behavior.
