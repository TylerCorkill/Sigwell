---
type: adr
project: "[[sigwell]]"
summary: "Dashboard sign-in uses hosted Clerk on the free Hobby plan with GitHub and Google OAuth and networkless JWT checks in the Worker; passkeys wait for Clerk Pro (~$25/month)."
status: accepted
date: 2026-12-08
supersedes: "[[0010-better-auth-for-oauth-and-passkeys]]"
superseded_by:
---
# Clerk Hobby for sign-in, with passkeys deferred to Clerk Pro

## Context
[[0010-better-auth-for-oauth-and-passkeys]] meant writing and running our own auth. In the stack decisions round ([08](../08-stack-decisions.md) #13–14) the choice was **Clerk** over Better Auth (Better Auth had been recommended). Clerk's free Hobby plan doesn't include passkeys; they're on Pro, at about $25 a month.

## Decision
- **Clerk (hosted), Hobby plan.** Users sign in with **GitHub or Google OAuth** through Clerk's React components, with restricted sign-up ([doc 06](../06-auth.md)).
- **Passkeys are deferred** until we pay for Clerk Pro. Turning them on is then a dashboard setting, with no code change.
- **Networkless session checks:** `@clerk/backend` `authenticateRequest` verifies Clerk's ~60-second JWT against `CLERK_JWT_KEY`, inside our plain `fetch` handlers. There is no call to Clerk per request.
- Clerk webhooks (signed with Svix) keep a small `user_cache` in D1 up to date, and close live sockets on `session.revoked` or `user.deleted`.
- Clerk's Frontend API runs on our domain (`clerk.example.com`), with its DNS record set to DNS only (grey cloud).

## Alternatives considered
- **Better Auth** ([[0010-better-auth-for-oauth-and-passkeys]]): passkeys at $0, but all the auth code is ours.
- **Paying for Clerk Pro now:** about $25 a month for passkeys and MFA.

## Consequences
- **v0 does not meet the original "OAuth and passkeys" requirement.** This is a deliberate trade for $0.
- Almost no auth code: hosted sign-in UI, account linking and session refresh come from Clerk.
- One more vendor, and a DNS dependency. Users live in Clerk; moving off means exporting and re-linking them.
- $0 up to about 50,000 monthly retained users. About $25 a month for passkeys, MFA or removing Clerk branding.
- Fresh-auth for sensitive actions depends on Clerk's reverification being available on Hobby. That's still to verify ([doc 10](../10-free-tier-verification.md)).
