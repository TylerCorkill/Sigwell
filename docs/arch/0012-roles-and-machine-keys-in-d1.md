---
type: adr
project: "[[sigwell]]"
summary: "Per-project owner/admin/viewer roles, invites, the audit log and all machine credentials (write keys, server keys, personal access tokens, stored hashed) live in our D1, and machines never authenticate through Clerk."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Keep roles and machine credentials in D1, not in Clerk

## Context
SDKs and backend scripts can't use OAuth. Roles are per project, which doesn't map neatly onto Clerk Organizations. And the authorization data should outlive any change of auth vendor.

## Decision
- **Roles in D1:** `members(project_id, user_id, role)`, with roles owner, admin and viewer ([doc 06](../06-auth.md) §4). Every `/api/*` handler works out the user's role for the project before touching Analytics Engine, the Durable Object or R2. `project_id` comes from the URL, never from the request body.
- **Machine credentials** (doc 06 §5):
  - Write keys `wk_live_…`: public by design, write-only, with an optional origin allow-list.
  - Server keys `sk_live_…`: secret, shown once, rotated with 24 hours of overlap.
  - Personal access tokens `pat_…`: read-only or dashboard-edit rights, for at most 90 days.

  All are stored as SHA-256 hashes. The collector caches key lookups for 60 seconds.
- Creating keys, changing roles, deleting a project or deleting a person's data needs **fresh auth**.
- Clerk Organizations aren't used. Invites are single-use hashed links that last 7 days.

## Alternatives considered
- **Clerk Organizations for roles.** Revisit only if we need org-level SSO.
- **Plaintext keys in D1.** Only write keys keep a plaintext display value, because they're public anyway.

## Consequences
- Changing auth vendor touches sign-in only, not authorization.
- Dashboard users and tracked end users stay separate. Clerk user data never goes to Analytics Engine or R2.
- Changes to keys or roles take up to 60 seconds to reach the collector, because of its cache.
