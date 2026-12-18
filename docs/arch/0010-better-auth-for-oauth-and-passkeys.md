---
type: adr
project: "[[sigwell]]"
summary: "Superseded by 0011: sign-in was first designed with the Better Auth library inside the query Worker, giving GitHub/Google OAuth and passkeys at $0 with users and sessions in D1."
status: superseded
date: 2026-12-08
supersedes:
superseded_by: "[[0011-clerk-for-auth-passkeys-deferred]]"
---
# Better Auth in the query Worker for OAuth and passkeys

## Context
The requirement was sign-in with **OAuth and passkeys**, at $0 and without a separate service ([doc 06](../06-auth.md) v0.1).

## Decision
- Run **Better Auth** with its passkey plugin inside the query Worker. Users, sessions and passkeys are stored in D1.
- GitHub and Google OAuth, plus passkeys as a full sign-in, with no passwords. People recover lost passkeys by signing in through OAuth.
- Sessions use HTTP-only cookies, stored hashed in D1.
- Cloudflare Access is removed from in front of the dashboard ([[0013-one-origin-for-dashboard-and-api]]).

## Alternatives considered
- **`arctic` plus SimpleWebAuthn with our own session code** was the fallback if Better Auth didn't work well with D1.
- **Clerk** was considered and later chosen ([[0011-clerk-for-auth-passkeys-deferred]]).

## Consequences
Superseded the same day, during the stack decisions round ([08](../08-stack-decisions.md) #13). The parts that didn't depend on Better Auth carried over to the Clerk design: roles and machine keys in D1 ([[0012-roles-and-machine-keys-in-d1]]), and one origin for the dashboard and API.
