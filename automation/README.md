# Jira Automation recipes for Precedent

Precedent writes each Jira issue's decision verdict to the `precedent` issue property. The
`jira:entityProperty` module indexes it, so JQL, filters, dashboards and Jira Automation can all
read it:

| JQL field | Type | Example |
|---|---|---|
| `precedentVerdict` | text | `precedentVerdict = conflict` (also `possible`, `aligned`, `related`, `clear`) |
| `precedentConflicts` | number | `precedentConflicts > 0` |
| `precedentPossible` | number | `precedentPossible > 0` |
| `precedentDecisions` | text | `precedentDecisions ~ "DEC-3"` |
| `precedentChangedAt` | date | `precedentChangedAt >= -1d` |

Conflicts marked as intentional are not counted. The property holds decision ids and verdicts
only, never "Fixed before?" or "Related work" matches, because those could reveal issues a reader
cannot open.

Jira Automation has no API that lets an app install rules for you, so each recipe below takes
about two minutes in **Project settings > Automation > Create rule** (or **Settings > System >
Global automation** for every project). Each rule uses only built-in triggers and actions.

> The property is written when Precedent checks an issue (on create, on edit, or from a backlog
> scan). Issues created before the upgrade get it on their next check: run **Scan open issues**
> in the Decision Ledger once after you upgrade. One scan covers the 2,000 most recently updated open
> issues.

---

## 1. Stop work from starting on a conflict

Ask before anyone starts work that contradicts a decision.

- **Trigger:** Work item transitioned, to `In Progress`
- **Condition:** JQL condition `precedentVerdict = conflict`
- **Actions:**
  - Transition the work item back to `To Do`
  - Comment: `This work contradicts {{issue.properties.precedent.decisions}} in the Decision Ledger. Open the Precedent panel to see why, mark it as intentional, or propose a change to the decision, then move it again.`

Teams that prefer a nudge to a block can drop the transition and keep the comment.

## 2. Daily conflict digest for each project lead

- **Trigger:** Scheduled, every weekday at 09:00, with the JQL
  `precedentVerdict = conflict AND statusCategory != Done`
- **Action:** Send email to `{{project.lead}}`
  - Subject: `{{lookupIssues.size}} open items contradict recorded decisions`
  - Body: `{{#lookupIssues}}{{key}} {{summary}}{{/}}` (each one's Precedent panel says which decision and why)

## 3. Label new conflicts for triage

- **Trigger:** Scheduled, every hour, with the JQL
  `precedentVerdict = conflict AND precedentChangedAt >= -1h AND labels != decision-conflict`
- **Action:** Edit work item fields: add the label `decision-conflict`

A board quick filter on `labels = decision-conflict` then shows the architecture review queue.

## 4. Tell the decision owner when their decision is challenged

- **Trigger:** Scheduled, daily, with the JQL `precedentDecisions ~ "DEC-3" AND precedentChangedAt >= -1d`
- **Action:** Send a Slack or Microsoft Teams message to the owner's channel: `{{lookupIssues.size}} new items touch DEC-3: {{#lookupIssues}}{{key}} {{/}}`

Make one rule per decision that matters most, or use rule 2 for everything.

## 5. Escalate review tasks that sit too long

Precedent opens review tasks, labelled `precedent-review`, when a decision's review date is
near (Decision Ledger > Import & settings > Review reminders).

- **Trigger:** Scheduled, weekly, with the JQL
  `labels = precedent-review AND statusCategory != Done AND duedate < -14d`
- **Action:** Comment, mentioning `{{issue.assignee}}` and the project lead: `This decision review is two weeks overdue. Keep the decision (set a new review date), supersede it, or deprecate it in the Decision Ledger.`

---

## Dashboards

- **Filter results** gadget on `precedentVerdict in (conflict, possible) AND statusCategory != Done ORDER BY precedentChangedAt DESC`
- **Two-dimensional filter statistics** on the same filter, with Project on one axis and
  `precedentVerdict` on the other, shows where decisions are being challenged most.
