# 12 — Multi-agent builds: brief, merge gate, review, statuses

How a lead session builds a batch of tickets with parallel implementation agents. Written after the v0 build (retro `2026-12-09-in-review-with-gaps` in the brain vault). In that build, nine tickets went to In Review with code defects. The only gate was each agent's own report plus a green build, and nothing compared the code to the ticket text.

## 1. Flow per wave

1. **Plan the wave.** Group tickets by dependency. For each pair of tickets in the wave (or already merged) that share state, a protocol or a component, write one line under "Cross-ticket interactions" in both agents' briefs (§2), naming the shared rule and who tests it. Example from v0: T27's LiveClient replays `hello` to late subscribers, and T28 resets its clock from every `hello`. Nobody owned that interaction, so a page opened minutes into a connection ran its clock behind.
2. **Run the agents** with the brief in §2, each in its own worktree.
3. **Merge** each branch, then run `pnpm merge-check` (`scripts/README.md`) on the result. It must pass before the next merge. A failure is fixed or explicitly allowed (with a reason in `scripts/merge-check-allow.txt`) before moving on.
4. **Decide deviations.** If an agent's report lists a deviation from an explicit rule in its ticket (a decision rule, a status code, an exact string, a limit), the lead **asks the user** before the merge stays in main. A Linear comment is not a decision. In v0, T13 built path 2a while its rule said "A6 unverified → 2b", and the deviation was only recorded in a comment.
5. **Reviewer wave** (§3) once the wave is merged and merge-check passes.
6. **Set statuses** (§4) from the reviewer results, with the comment in §5.

## 2. Implementation brief (template)

Copy this into the brief for each run. Change only the run-specific parts (marked ⟨…⟩).

> You implement ONE ticket. The spec is `tickets/<ID>.md`: follow it exactly (paths, names, status codes, limits, strings, acceptance criteria). Read `tickets/_context.md`, your ticket, the docs it cites, and the code of the tickets it depends on (read their READMEs and exports, don't guess APIs).
>
> Run decisions: ⟨accounts available or not; commands never to run⟩.
>
> - Stay inside the files your ticket owns. Mention every shared file you touch.
> - **Explicit rules are not yours to change.** If a ticket rule is impossible or contradicts merged code, do the smallest fix, but report it under "Deviations — needs lead decision" with the ticket line you departed from. Never pick the other branch of a decision rule yourself.
> - **Cross-ticket interactions:** ⟨one line per interaction, e.g. "LiveClient (T27) replays the last `hello` to late subscribers; your page model (T28) resets its clock on every `hello`. Add a test that mounts your page after the connection has been open for minutes."⟩
> - No `TODO(Tnn)` for a ticket that is already merged: use its API now. A TODO for a later ticket is fine.
> - When you add a dependency, don't pipe `pnpm add` through `tail`. Quote any `WARN deprecated` line verbatim in your report.
> - Before finishing, run typecheck, lint, test and build for the packages you touched, `pnpm format:check` on your files, and root `pnpm typecheck && pnpm lint` if you touched shared config. All must pass. Commit with `<ID>: <title>`.
>
> Final report: branch and commits; what was built; each acceptance criterion as **done / needs account / not done + why**; deviations (and which need a lead decision); shared files touched; what the next tickets must know.

Keep the brief for a run in the repo (for example `tickets/briefs/<run>.md`) or the vault, not a temp folder. A retro needs to be able to read it later.

## 3. Reviewer wave

Fresh-context agents that did not build the tickets. Give each reviewer 2–4 tickets, keeping tickets that share state together (T27/T28/T29 in v0). Prompt:

> For each ticket: read `tickets/<ID>.md`, then the code and tests it produced (commits `<ID>:` on main). For every acceptance criterion and every stated behaviour (exact strings, limits, status codes, decision rules, states), say whether the code does it, with file:line. Then check the interactions between your tickets. Report defects only, each with the ticket line, the code line and a concrete failing case. Don't fix anything.

The lead checks each finding before acting on it: run the command, read the cited lines, and drop what doesn't hold. In the 2026-12-09 review, 2 of the findings were wrong.

## 4. Statuses

| Status | Means |
| --- | --- |
| Backlog | Not started. |
| In Progress | An agent is building it. |
| In Review | Merged; merge-check passed; the reviewer wave found no open code defect. What remains needs the user: an account, hardware, or a decision listed in the comment. |
| Done | Every acceptance criterion is done and checked. Nothing left for the user. |

A ticket with an open code defect stays **In Progress**, even if the rest needs an account.

## 5. Linear comment when moving a ticket

```
Merged: <what, commits>.
Reviewed against the ticket: <date>, reviewer wave <n>; <no open defects | defects fixed in <commit>>.
Deviations: <none | ticket line → what was built; decided by the user on <date>>.
Needs account / hardware: <list, or none>.
Not run: <checks that exist but were not run, and why>.
```

"Reviewed against the ticket" is the line that was missing in v0. Without it, "In Review" read as "reviewed" when it meant "waiting on accounts".
