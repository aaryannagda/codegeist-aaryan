---
name: precedent
description: Check planned code changes against the team's recorded architecture and product decisions (Precedent decision ledger in Jira/Confluence) before adopting, replacing or removing a technology, vendor, library or architectural approach; look up past fixes before fixing a bug; find related work in other teams before starting a feature; and record new decisions when the user makes one.
---

# Precedent: respect the team's decisions

Precedent is an Atlassian Forge app that keeps the team's decision ledger: each decision (DEC-n) records the option chosen, the options rejected with the reason for each, a rationale, tags, a status and sometimes a review-by date. It is exposed to you as MCP tools from the `precedent` server.

## When to call it

Call `check-against-decisions` **before you write code** whenever the task would:

- add a new dependency, framework, database, queue, cloud service, SaaS vendor or SDK;
- replace or remove an existing one ("migrate X to Y", "drop X", "rewrite in Y");
- change an architectural pattern (sync vs async calls, monolith vs services, REST vs GraphQL, auth provider, data residency, analytics tooling).

Pass a one- or two-sentence plain-language description of what you are about to do as `text`, e.g. `"Replace the Kafka publisher in checkout with direct HTTP calls to the inventory service"`. If the work is tracked in Jira, pass `issueKey` instead.

Precedent matches names, not meanings, so write the plan the way the ledger does:

- **Learn the names first.** Once per session, before the first check, call `search-decisions` with no inputs. Its `digest` lists every decision in force in one line, with the exact option names.
- **Spell products correctly and name them.** Fix the user's typos ("Firebsae" → "Firebase Auth") and name the concrete tool *and* its category: `"Add Mixpanel (a third-party product analytics SDK) to the driver app"`, not `"add some tracking"`.
- **Search for rules, not only tools.** When the task touches deployments, security, compliance or data residency, also call `search-decisions` with those keywords: a policy ("no Friday deploys") has no product name for the check to find.

## How to act on the result

Follow `agentInstruction` first:

- `STOP_AND_CONFIRM_WITH_USER` (a `conflict`): stop and tell the user. Quote the decision id, `rejectedOption` and the original `rejectionReason`, and link `sourceUrl`. Offer three paths: follow the decision, ask `whoToAsk`, or propose superseding it. Do not silently work around it.
- `SUGGEST_REVIEW_FIRST` (a `possible`): mention it in one line and continue only if the user's intent clearly differs from what the decision covers.
- `PROCEED`: go ahead. On an `aligned` finding, prefer `chosenOption` when there is a choice to make.

Also:

- `readAs` is set: Precedent guessed at a misspelling (`written` → `option`). Confirm with the user that this is the product they meant.
- `reviewOverdue: true`: say the decision is past its review date; revisiting it may be the right move.
- `aiSecondOpinion` is set (`matchQuality: "ai"`): no option was named; an Atlassian-hosted model judged that the plan may go against a policy decision and quoted both texts (`workQuote`, `decisionQuote`). Show the quotes and let the user decide; it is never more than `possible`.

Use `search-decisions` / `get-decision` when the user asks why something is the way it is ("why do we use Keycloak?").

## Before fixing a bug: `find-past-fixes`

Call it with the Jira `issueKey`, or with `text` that quotes the error message or exception name, **before you write a fix**. It returns resolved bugs that look like the same one and whether their fix held.

- `INSPECT_REVERT_BEFORE_REAPPLYING`: a past fix for this bug was reverted, or its deployment was rolled back (`outcome: rolled_back`). Read the revert pull request (`revertPullRequests[].url`, e.g. with `gh pr diff`) and tell the user why it was rolled back before you reapply anything like it.
- `READ_WHY_THE_FIX_DID_NOT_HOLD`: the bug was fixed, then reopened. Read the past bug first; the obvious fix may already have failed.
- `READ_PAST_FIX_FIRST`: the same bug was fixed before. Look at how (`pullRequests`), and say so to the user.
- `PROCEED`: nothing similar was fixed before. `outcome: no_revert_detected` means no revert was found, not that the fix is proven.

## Before starting a feature: `find-related-work`

Call it with a short description of what you are about to build (or the epic's `issueKey`). On `TALK_TO_OWNERS_FIRST`, tell the user which team already has open work on it (`team`, `owner`, `progress`, `goals`, `deployment`, `url`) before you write code that may duplicate it.

## Pull requests

If the repository is on Bitbucket with the Precedent merge check, a pull request that adds a rejected dependency (or removes a chosen one) fails the check and gets a comment. Calling `check-against-decisions` before you open the PR saves the round trip.

## Recording decisions

When the user makes a decision during the session ("let's go with Postgres, not Mongo, because we need transactions"), offer to record it, then call `record-decision` with `chosen`, `rejected` (formatted `Option - reason; Option - reason`) and `rationale`. Only call it after the user confirms the wording.

## Rules

- Never invent decision ids, reasons or links. Use only what the tools return.
- A decision is not a blocker; it is context. Make sure changes are made knowingly.

## Setup

An Atlassian admin enables external MCP access for Precedent (Atlassian Administration → Apps → Sites → Connected apps). Then:

```
claude mcp add --transport http precedent https://mcp.atlassian.com/forge/<app-id>
```

Run `/mcp` to complete the OAuth sign-in. Copy this folder to `~/.claude/skills/precedent/` (or your agent's skills directory) to load this skill.
