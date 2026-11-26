# M2A JWT compatibility

`jsonwebtoken 9.0.3` signs the reviewed tokens using a string secret from `JWT_SECRET` and the default HS256 signing algorithm. Issuers add `iat` and `exp`. The inspected issuers do not set standard `sub`, `iss`, `aud` or JWT ID. Admin account ID is `id`. `passwordVersion` is an account epoch, not a token format version. The current general verifier branches on support kind and conditionally enforces session ID and password version. No explicit clock tolerance or algorithm allowlist is set at that call site. [Node library verification reference](https://github.com/auth0/node-jsonwebtoken#jwtverifytoken-secretorpublickey-options-callback) · [Express verifier](../../server/src/middleware/auth.ts)

| Token family | Claims and lifetime | Migration boundary |
| --- | --- | --- |
| Staff access | `id,username,passwordVersion,instituteId,role,sessionId`, 1 hour | Require correct purpose/shape, current Admin, session and scope. Nullable institute is intentional for suitable global roles. |
| Marketplace registration | `id,userId,role,instituteId`, 30 days | Sessionless legacy artifact. Keep on Express or require re-login under an approved compatibility policy. |
| Student portal | `studentId,instituteId,role=STUDENT,sessionPurpose=STUDENT_PORTAL`, 30 days | Require distinct kind and current tenant/student/enrollment policy. |
| Public quiz guest | `studentId,instituteId,role=STUDENT`, 30 days | Guest only. A missing purpose never grants portal or Copilot access. |
| Staff account selection | `verifiedPhone`, 5 minutes | Proof only. New proofs must carry an explicit purpose and be bound to selection. |
| Student selection | `purpose=STUDENT_ACCOUNT_SELECTION,instituteId,normalizedPhone,studentIds`, 5 minutes | Selection only. Recheck membership and phone without logging claim values. |
| Signup proof | `verifiedPhone,purpose=signup`, 10 minutes | Signup only. Distinguish consumption from session issuance. |
| Support | `kind=SUPPORT_SESSION,sessionId,actorAdminId,instituteId,role`, up to 15 minutes | Load current actor and durable session with action scope. Never treat it as ordinary staff access. |
| Enrollment invite | Tenant/batch/recipient/issuer and nonce, 7 days on inspected issuance | Public enrollment capability only. Keep with domain and persisted invite checks. |

Pin HS256 at trusted configuration in each compatibility verifier, require `iat` and `exp`, validate expected claim types and bound sizes/lifetimes. For legacy tokens without issuer/audience, permit only reviewed legacy token shapes on their dedicated verifier. New contract versions should require configured issuer/audience and purpose. Keep strict verification for those versions. Reject unsupported keys/algorithms and do not derive algorithm or key from token data. Use an isolated high-entropy signing key. [PyJWT API](https://pyjwt.readthedocs.io/en/stable/api.html)

The isolated sample round-tripped both ways with PyJWT 2.15.1 and jsonwebtoken 9.0.3. Both rejected wrong-key, wrong-algorithm, expired and malformed synthetic inputs using a fixed HS256 allowlist. Strict Python rejected missing expiry, which the Node library in the probe accepted. This is a library result. Full route behavior, session revocation, issuer/audience rules and client recovery still require fixture testing. [Probe evidence](evidence/m2-local-results.json)
