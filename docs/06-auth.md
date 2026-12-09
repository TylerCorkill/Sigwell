# 06 — Authentication & Authorization: Clerk (OAuth now, passkeys later)

> Status: Proposal v0.2 · 8 December 2026. **Changed from v0.1:** Clerk (hosted) replaces Better Auth, per [08 — Stack Decisions](./08-stack-decisions.md) #13. Fits the [00 — Cloudflare-only build plan](./00-build-plan-cloudflare.md) and carries over to [02 — scale-out](./02-architecture.md). Items marked **(verify)** still need a real account; the rest were checked on 2026-12-08 ([10](./10-free-tier-verification.md)).

## TL;DR

- **Clerk handles sign-in, users and sessions.** Users sign in with **GitHub or Google OAuth** through Clerk's components, embedded in our React app. There are no passwords.
- **Passkeys are deferred.** They're on **Clerk Pro (~$25/mo)**, not the free Hobby plan. Turning them on later is a dashboard setting plus Pro billing, with no code change. Until then, v0 doesn't meet the original "OAuth **and** passkeys" requirement. That's a deliberate trade for $0.
- **The Worker verifies sessions locally.** `@clerk/backend`'s `authenticateRequest` checks Clerk's short-lived session JWT against a public key held as a Worker secret (`jwtKey`), so no call goes to Clerk per request.
- **Roles and keys stay ours, in D1:**
  - per-project `members` (owner / admin / viewer)
  - `api_keys` (write keys, server keys, personal access tokens)
  - `audit_log`
  - a small `user_cache` kept in sync by Clerk webhooks
- **Machines don't use Clerk.** SDKs use write-only project keys, and backends and scripts use secret keys and tokens, as in v0.1.
- **Cost: $0** on Clerk Hobby (up to 50,000 monthly retained users per app; confirmed 2026-12-08, see [10](./10-free-tier-verification.md)). **$25/mo** when passkeys, MFA or removing Clerk branding matter.

---

## 1. Where auth sits

```mermaid
flowchart LR
  subgraph Browser
    UI[Dashboard SPA<br/>React · @clerk/clerk-react]
  end
  subgraph Clerk["Clerk (hosted)"]
    FAPI[Frontend API<br/>clerk.example.com]
    BAPI[Backend API + webhooks]
  end
  subgraph IdP["OAuth providers"]
    GH[GitHub]
    GO[Google]
  end
  subgraph CF["Cloudflare · app.example.com"]
    QW[Query Worker<br/>/api/query · /api/archive · /api/live · /api/webhooks/clerk]
    DO[Live Durable Object]
    D1[(D1<br/>members · api_keys · audit_log · user_cache)]
  end
  subgraph Ingest["ingest.example.com"]
    CW[Collector Worker]
  end
  UI <-->|sign-in, token refresh| FAPI
  FAPI <-->|OAuth| GH
  FAPI <-->|OIDC| GO
  UI -->|__session cookie, JWT ~60 s| QW
  QW -->|verify JWT locally, jwtKey| QW
  BAPI -->|user.created / updated / deleted, Svix-signed| QW
  QW --> D1
  QW -->|verified user + project| DO
  SDK[SDKs] -->|write key| CW
  CW -->|key lookup, cached 60 s| D1
```

**Hostnames:**
- `app.example.com` serves the dashboard and API from one origin. Clerk's `__session` cookie is first-party and sent automatically, so no CORS is needed.
- `clerk.example.com` is Clerk's Frontend API on our domain (a production requirement, set up through DNS records in Cloudflare; set the `clerk` CNAME to **DNS only** (grey cloud), because Clerk's DNS check fails behind Cloudflare's proxy; confirmed 2026-12-08, see [10](./10-free-tier-verification.md)).
- `ingest.example.com` serves the collector. It is public and never reads the session cookie.

---

## 2. Sign-in

| | v0 (Clerk Hobby, $0) | Later (Clerk Pro, ~$25/mo) |
|---|---|---|
| GitHub OAuth | ✅ Our own GitHub OAuth app in production | ✅ |
| Google OAuth | ✅ Our own Google client in production | ✅ |
| Passkeys | ❌ | ✅ Enable in the Clerk dashboard. Clerk's components show "Use passkey" and offer autofill |
| MFA, no Clerk branding | ❌ | ✅ |

- **Components:** `<SignIn />`, `<UserButton />` and `<UserProfile />` from `@clerk/clerk-react`, styled through Clerk's `appearance` API with Tailwind classes. Our own UI uses React Aria Components (08 #11). Clerk's components are the one exception.
- **Account linking:** Clerk links GitHub and Google accounts that share a verified email. We never link on our side.
- **Restrict who can sign up:** set Clerk's sign-up mode to *restricted* (Dashboard label "Invite-only"), so a personal deployment isn't open to everyone. Do not rely on the allow-list: Clerk documents it as a paid-plan feature for production (changed 2026-12-08, see [10](./10-free-tier-verification.md)). Restricted mode shows no plan requirement in the docs, but **(verify)** on a real Hobby instance. Invites into a project are still ours (§4).

---

## 3. Sessions and request authentication

| Property | Value |
|---|---|
| Browser credential | Clerk's `__session` cookie: a JWT valid ~60 s, refreshed in the background by Clerk's JS |
| Worker check | `clerk.authenticateRequest(request, { jwtKey: env.CLERK_JWT_KEY, authorizedParties: ['https://app.example.com'] })`. Networkless verification. It runs inside our plain `fetch` handlers (08 #6), with no framework needed |
| User identity | `userId` (`user_…`) from the token's `sub` |
| Revocation | Sign out or revoke in Clerk. Existing JWTs expire within ~60 s. Live WebSockets are closed by a `revoke` message when the `session.revoked` or `user.deleted` webhook arrives |
| Fresh auth for sensitive actions | Use Clerk's **reverification** if the Hobby plan includes it. The docs show no plan restriction, but **(verify)** on a real Hobby instance, see [10](./10-free-tier-verification.md). Otherwise require a sign-in within the last 10 minutes by checking the session's creation time with Clerk's Backend API, which costs one API call per sensitive action, not per request |
| CSRF | `SameSite=Lax` cookies, plus an `Origin` check on non-GET requests and `authorizedParties` |

**Live WebSocket:** the upgrade request carries `__session`. The Worker verifies it, checks membership, and forwards to the Durable Object with `userId` attached. Because the JWT lifetime is short, sockets close after **1 h** and the client reconnects with a fresh token.

**Archive proxy for DuckDB-WASM:** these are same-origin fetches, so the cookie is sent with each `Range` request. A long DuckDB query may span token refreshes. Clerk JS refreshes the cookie in the background, and the proxy accepts any currently valid token.

---

## 4. Authorization (unchanged from v0.1)

```
members(project_id, user_id /* Clerk user_… id */, role CHECK (role IN ('owner','admin','viewer')), created_at)
```

| Action | viewer | admin | owner |
|---|---|---|---|
| View dashboards, run queries, live tiles, DuckDB over archive | ✅ | ✅ | ✅ |
| Edit dashboards, saved queries, tracking plans, promoted properties | — | ✅ | ✅ |
| Manage write and server keys, invite members | — | ✅ (fresh auth) | ✅ (fresh auth) |
| Change roles, delete project, run data deletion | — | — | ✅ (fresh auth) |

- Every `/api/*` handler resolves `(userId, project)` → role before touching Analytics Engine, the Durable Object or R2. `project_id` comes from the URL, never from the request body.
- **Invites:** a single-use link (hashed token, 7 days) stored in D1. The invitee signs in through Clerk and is added to `members`. Clerk Organizations aren't needed for per-project roles. Revisit them if we need org-level SSO.

---

## 5. Machine credentials (unchanged; not Clerk)

| Credential | Used by | Scope | Storage |
|---|---|---|---|
| Write key `wk_live_…` | SDKs | Write events to one project. Public by design. Optional origin allow-list | SHA-256 in D1. The collector caches lookups for 60 s |
| Server key `sk_live_…` | Backends, `/v1/import` | Write and bulk import to one project. Secret | Hashed, shown once, rotate with 24 h overlap |
| Personal access token `pat_…` | Scripts, DuckDB CLI via the archive proxy | Read-only or dashboard-edit rights on chosen projects, ≤ 90 days | Hashed. Requires fresh auth to create |

The Worker accepts either a Clerk session or `Authorization: Bearer pat_…` on `/api/*`. Rate limits (Workers rate-limiting binding; no plan restriction in the docs, counts are per location and approximate, **(verify)** it's on Free, see [10](./10-free-tier-verification.md)): `/api/*` per user, and the collector per write key.

---

## 6. Data model (D1)

| Table | Purpose |
|---|---|
| `user_cache` | `user_id`, `email`, `name`, `image`, `deleted_at`. Filled by Clerk webhooks (`user.created` / `updated` / `deleted`) so member lists don't call Clerk |
| `members` | Per-project roles (§4) |
| `invites` | Hashed token, project, role, expiry, used_at |
| `api_keys` | `kind` (write / server / pat), project, user, hash, scopes, allowed_origins, expires_at, revoked_at |
| `audit_log` | Key creation and rotation, role changes, deletion runs, invite use. Sign-in events stay in Clerk's own logs |

**Webhook endpoint:** `POST /api/webhooks/clerk`, verified with the Svix signature headers and `CLERK_WEBHOOK_SECRET`. On `user.deleted`: remove memberships, revoke that user's tokens, close their sockets, and anonymise `user_cache`.

**Analytics data and auth data stay separate:** dashboard users are not the tracked end users (`distinct_id`). Clerk user data never goes to Analytics Engine or R2.

---

## 7. Trade-offs we accepted by choosing Clerk

| Gave up | Got |
|---|---|
| Passkeys at $0 (Better Auth would have had them) | Almost no auth code: hosted sign-in UI, account linking, session refresh, bot protection |
| All user data in our own D1 | Users are stored with Clerk. They can be exported through Clerk's Backend API, and GitHub/Google ids are stable, so moving off means re-importing users and re-linking on next sign-in |
| Fully Cloudflare stack | One extra vendor and a DNS dependency (`clerk.example.com`) |
| Fixed $0 forever | $0 up to the Hobby cap. ~$25/mo when we want passkeys, MFA or no branding, or pass ~50K monthly users |

## 8. Cost

| Plan | Price | What changes |
|---|---|---|
| Clerk Hobby | **$0** | OAuth, sessions, components, up to 50,000 monthly retained users per app (the older 10K figure is obsolete; confirmed 2026-12-08, see [10](./10-free-tier-verification.md)) |
| Clerk Pro | **$25/mo** ($20/mo billed yearly), 50,000 MRU included, then $0.02 per retained user (confirmed 2026-12-08, see [10](./10-free-tier-verification.md)) | Passkeys, MFA, no Clerk branding |

The Worker side is unchanged: networkless JWT checks use no Clerk API calls and no D1 reads per request. D1 usage is a few rows for webhooks, invites and keys.

## 9. Scale-out (doc 02)

Clerk works the same with the doc 02 Go/TS query API (`@clerk/backend` or Clerk's Go SDK). D1 tables move to Postgres. Enterprise SSO (SAML) is available on Clerk's higher plans, or through Clerk Organizations.

## 10. Delivery

| Phase | Auth scope |
|---|---|
| **v0** | Clerk Hobby: GitHub + Google sign-in, restricted sign-up, networkless JWT checks in Workers, `members` (owner/viewer), write keys, `user.deleted` webhook |
| **v1** | Admin role, invites, fresh-auth gate, personal access tokens, server keys, audit log |
| **v1.5 (when we pay)** | Clerk Pro: passkeys, MFA |

## 11. Open items to verify

Checked on 2026-12-08 without a Clerk or Cloudflare account; evidence in [10](./10-free-tier-verification.md).

1. Clerk Hobby limits: **confirmed** (50,000 monthly retained users; Pro $25/mo). Restricted sign-up and reverification on Hobby: **unverified (verify)**, no plan gate in the docs; the allow-list is **paid-only**.
2. Clerk's production DNS for `clerk.example.com`: **confirmed**, DNS only (grey cloud).
3. `@clerk/backend` in Workers without Node compatibility flags: **confirmed locally** (workerd, 2.35.0, 53 KiB gzip); deployed run still open.
4. Workers rate-limiting binding on Free: **unverified (verify)**, documented without a plan restriction; approximate per-location counts.

### Sources

- Clerk docs: [authenticateRequest()](https://clerk.com/docs/reference/backend/authenticate-request), [Manual JWT verification](https://clerk.com/docs/guides/sessions/manual-jwt-verification.md), [verifyToken()](https://clerk.com/docs/reference/backend/verify-token.md), [Backend-only SDK guide (V8 isolates / Workers)](https://clerk.com/docs/guides/development/sdk-development/backend-only)
- Clerk pricing (third-party): [shiftfast](https://shiftfast.dev/blog/clerk-pricing), [activepieces](https://www.activepieces.com/blog/clerk-pricing-2026-free-pro-and-business-plans), [budgetforge](https://www.budgetforge.dev/tools/clerk-pricing-2026), [checkthat](https://checkthat.ai/brands/clerk/pricing)
- Standards: [OAuth 2.0 Security BCP (RFC 9700)](https://www.rfc-editor.org/rfc/rfc9700), [WebAuthn Level 3](https://www.w3.org/TR/webauthn-3/) (for the passkey phase)
