# Authentication compatibility

Admin login currently supports password and OTP/onboarding paths. Admin JWTs carry account and session context and expire after one hour. Refresh tokens are opaque 40-byte random values encoded as hex, stored with a 30-day expiry and rotated through the existing JSON contract. Durable `AdminSession` revocation, current membership and password version affect access. Existing hashes are bcryptjs with cost 10 in the inspected creation paths. Browser and Expo attach bearer tokens and implement refresh separately. Expo persists sessions using its storage helpers and replays selected offline mutations after recovery. [Auth controller](../../server/src/controllers/authController.ts) · [Auth middleware](../../server/src/middleware/auth.ts)

| Principal or token | Compatibility evidence to capture |
| --- | --- |
| Teacher and institute admin | Hash encodings, Unicode and bcrypt byte-boundary cases, HS256 interoperability, exact claims/expiry, legacy token compatibility, disabled/revoked account, plan gates and role freshness. |
| Refresh and logout | JSON token pair, simultaneous rotations, replay, expiry, logout and password-change revocation. Use one authority during transfer and verify both clients recover. |
| Student and parent paths | Institute/slug-scoped OTP and account selection, student token kind and expiry, portal-only authorization, learner visibility and older tokens. Fixtures distinguish public registration/lookup from authenticated reads. |
| Super admin | Reauthentication purpose and expiry, durable support session, refresh and revocation, scoped mutation restrictions and audit linkage. |
| Invite/proof/replay | One-time and expiry rules, restricted token audience/algorithms, cursor signatures, marks review tokens and idempotency. |

Use a maintained JWT library with an explicit algorithm and claim policy and a bcrypt implementation tested against synthetic legacy hashes. Preserve externally observed token behavior, denial shapes and header handling. Unify online session revocation with any new cache policy. Verify web/mobile recovery and 401/403 handling. Keep existing CORS origins, allowed headers and proxy trust rules under review. Check host and cookie behavior for any route where it is applicable. Record refresh transaction and concurrency behavior independently before taking ownership, and review fixes as separate compatibility changes.
