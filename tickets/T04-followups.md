# T04 follow-ups (drafts, not yet created in Linear)

The T04 spike ran without Cloudflare, Clerk or Linear write access, so these are drafts. Create each in team **Xttqme** (`XTT`), project **Pulse analytics platform**, with the label `Improvement` plus the area label shown, and comment on the affected ticket with a link. Evidence: `docs/10-free-tier-verification.md`.

---

## F1 — T04 follow-up — Check whether enabling R2 needs a payment method

Milestone: v0 · Labels: `infra`, `Improvement` · Affects: T03 (and doc 00 §5 "no card on file")

**Finding (C1, unverified).** R2 "Get started" says an R2 subscription is needed and to "complete the checkout flow"; the R2 marketing page says "no credit card required". The docs never say whether the checkout asks for a card.

**What to do.** The owner opens dashboard → R2 on the Free account before T03 and reports whether a card is requested. If no card: close this issue and mark C1 confirmed in doc 10 and doc 00 §10 item 11. If a card is required: owner decision before T03 starts, one of (a) accept a card on file with the account spend limits/notifications set and update doc 00 §5, (b) use another object store for `incoming/` and `archive/` (re-plan T09, T14, T16), (c) stay on DO-only storage for v0. Do not add a card as part of this check.

**Acceptance.** C1 verdict recorded in `docs/10-free-tier-verification.md`; decision written in doc 00 §5 if a card is needed.

---

## F2 — T04 follow-up — Zero Trust Free asks for payment details

Milestone: v0 · Labels: `infra`, `Improvement` · Affects: T03 §9, doc 00 §3.8 and §5

**Finding (C2, changed).** Cloudflare One setup: onboarding requires "selecting a subscription plan and entering your payment details"; on the Zero Trust Free plan it "is still needed but you will not be charged" (Free is for under 50 users). This conflicts with "no card on file".

**What to do.** Owner chooses: (a) skip Cloudflare Access for previews (T03 §9 already allows this: previews protected only by Clerk sign-in; update doc 00 §3.8 to say so), or (b) add a card for Zero Trust Free only and update doc 00 §5. Recommended: (a), since previews also require Clerk sign-in (T17) and production never uses Access.

**Acceptance.** Decision recorded; doc 00 §3.8/§5 and `infra/README.md` agree.

---

## F3 — T04 follow-up — T17 notes from the Clerk checks

Milestone: v0 · Labels: `auth`, `Improvement` · Affects: T17 (and T43)

No design change; add to T17's spec:
- Sign-up mode **restricted** (Invite-only); do not use the allow-list (paid-only for production, B2). Add the owner by invitation or in the Clerk dashboard.
- `clerk.<domain>` CNAME must be **DNS only** (B4).
- `authenticateRequest` needs `jwtKey` and `authorizedParties`; session cookies also need `__client_uat` (older than the token `iat`), or send `Authorization: Bearer` (B3, `spikes/t04/clerk-backend/`). `@clerk/backend` works without `nodejs_compat` (local run; 53 KiB gzip).
- Confirm restricted mode and reverification on a real Hobby instance; if reverification is not on Hobby, T43 uses the 10-minute sign-in check (doc 06 §3).
