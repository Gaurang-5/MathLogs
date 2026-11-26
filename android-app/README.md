# MathLogs native Android

Kotlin + Jetpack Compose + Android SDK. Open **this directory** in Android Studio.
This independent Gradle project shares the repository and existing Express/Prisma/PostgreSQL backend with the web app. `mobile/` remains the existing Expo app; `client/android/` is the older Capacitor wrapper. Neither is the native app entry point.

## First milestone

This is the native build foundation: launcher activity, Compose welcome screen, light/dark MathLogs theme, safe system insets and scalable text previews. There are no live accounts, fake student records, implemented sync, or fee writes in this milestone. Teacher and student flows will be implemented separately against actual backend permissions.

## Run

1. Open `android-app/` in Android Studio and let Gradle sync.
2. Install Android SDK Platform 36.1 and Build Tools 36.0.0 if prompted.
3. Select the `app` configuration and an emulator or Android phone (API 26+).
4. Run. Debug installs use `app.mathlogs.android.debug` to coexist with older apps.

Command line, with `ANDROID_HOME` pointing to the Android SDK and JDK 17+ installed (Gradle 9.2.1 also supports the local JDK 25):

```sh
./gradlew :app:assembleDebug :app:lintDebug
./gradlew :app:installDebug
```

The output APK is `app/build/outputs/apk/debug/app-debug.apk`. SDK paths belong in ignored `local.properties` or environment variables. Release signing and final application ID must be settled before publishing.

## Agreed direction and next work

- Dedicated native Android frontend in this monorepo, developed on `codex/android-app`.
- Existing backend remains authoritative for identity, permissions, marks and financial rules.
- Design reference: `../DESIGN.md` plus the latest Stitch handoff in the “Plan MathLogs Android app” chat. The later teacher/student design supersedes earlier navigation proposals; do not infer implemented features from mockups.
- Next: API contract audit, teacher/student authentication and session handling, then one real read-only batch workflow.
- Offline work: introduce Room local records and a durable outbox, then WorkManager sync with idempotency and conflict review. Do not queue payment writes until the server contract makes retries safe.
- Scanning: CameraX capture and teacher-reviewed marks; server OCR requires connectivity.
- Subsequent milestones: teacher/student navigation, tests/results, scanner review, fee workflows, accessibility and device tests, signed releases.

Dependencies are pinned to a compatible baseline, not automatically upgraded to the latest releases. The app currently needs no camera or network permissions; introduce them with the features that use them.

## Verification — 22 October 2026

`./gradlew :app:assembleDebug :app:lintDebug` succeeded using the installed JDK 25 and SDK 36.1. A debug APK was produced. Lint reported no errors, with warnings for newer dependency versions, the missing launcher icon, and explicit Android 12+ backup/transfer rules. These remain follow-up work. No native emulator or physical-device run has been verified yet; compilation is not runtime validation.
