---
name: review-ticket
description: Review loop for any ticket we write. Hands the ticket to the Junior Agent (a Sonnet subagent that asks the dumbest, most literal questions a new hire would), answers every question with the main model, folds the answers back into the ticket, and repeats until Junior Agent has no questions left. Use whenever a ticket is written or the user says "review this ticket", "run junior on it", or "/review-ticket <ticket>".
---

# Ticket review loop

Input: a ticket — a file path, a Linear issue ID (e.g. `ENG-123`), or ticket text in the conversation. Default to the ticket just written in this conversation if none is named.

## Loop

1. **Load the ticket.** Read the file, fetch the Linear issue (`get_issue`), or take the text. Keep a working copy of the ticket text.

2. **Ask Junior.** Spawn the `junior-agent` subagent (Agent tool, `subagent_type: "junior-agent"`) with:

   > ROUND 1. Here is the ticket. Ask your questions.
   > ---
   >
   > <full ticket text>

   Keep the agent's ID: every later round goes to the **same** agent via `SendMessage`, so it remembers what it already asked.

3. **Answer every question yourself (main model).** For each question:
   - Answer from the codebase, `docs/`, this conversation and what the team has already decided. Look things up — read the code, check the docs. Be concrete: file paths, field names, exact behaviour.
   - If it's genuinely a product/business decision you can't make, mark it **NEEDS USER** with your recommended answer. Don't invent decisions.
   - If the question is out of scope, say so and add it to the ticket's "Out of scope" list.

4. **Fold answers into the ticket.** Don't just reply in chat — update the working copy so the next reader doesn't need to ask: add definitions, file locations, acceptance criteria, edge cases, error behaviour, test steps, an "Out of scope" section, and an "Open questions" section for NEEDS USER items.

5. **Send back to Junior** via `SendMessage` to the same agent:

   > ROUND <n+1>. Answers:
   >
   > 1. <answer>
   > 2. <answer>
   >
   > ...
   > Revised ticket:
   > ---
   >
   > <full revised ticket>

6. **Repeat** steps 3–5 for as many rounds as it takes. There is no round limit: the loop ends only when Junior replies `NO QUESTIONS`. The goal is a ticket a junior engineer can implement without asking anyone anything.
   - **NEEDS USER doesn't end the loop.** When a round has questions only the user can decide, ask the user then and there (AskUserQuestion, with your recommended answer first). Fold their answer into the ticket and keep looping. Don't send Junior a "NEEDS USER" non-answer.
   - **If Junior asks the same thing again,** your last answer wasn't concrete enough. Answer it again with specifics (exact file, field, value, example), not by pointing back to the earlier answer.

## Finish

- **Local file:** write the revised ticket back to the file.
- **Linear issue:** show the user the revised description and ask before saving it with `save_issue`.
- Report to the user in a short summary:
  - how many rounds it took to reach `NO QUESTIONS`
  - the biggest gaps the review found (3–5 bullets)
  - the decisions the user made along the way
