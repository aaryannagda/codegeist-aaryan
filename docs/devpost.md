# Devpost submission draft: Precedent

Fill-in fields are marked **TODO**. Everything else can be pasted as is.

---

## Project name
Precedent

## Tagline (200 characters max)
Your team already decided. Precedent makes sure the work knows. It checks Jira issues, Confluence pages, Rovo chats and AI coding agents against the decisions your team already made.

## Category
**Apps for Software Teams**

## Bonus prizes
- **Best Agents (Rovo):** `rovo:agent` with 7 reusable `rovo:action` modules
- **Best app with Atlassian MCP:** `rovo:mcp` exposing 5 tools, plus an open-source `SKILL.md` for third-party agents
- **Best Teamwork Graph integration:** consumes the Teamwork Graph API (curated queries)

## Links
- Install link (production, Jira + Confluence): see the README at https://github.com/aaryannagda/codegeist-aaryan
- Code: https://github.com/aaryannagda/codegeist-aaryan
- Demo video: **TODO: YouTube link**

---

## Inspiration

Every team I have worked with has made the same decision twice.

Someone picks PostgreSQL over MongoDB after a data-loss incident, or rules out a third-party analytics SDK after a security review. The reasoning goes into an ADR or a meeting note and the team moves on. Six months later a new ticket says "evaluate MongoDB for the returns service". Nobody remembers the incident, and the decision gets made again, or quietly undone.

AI coding agents make this worse. They will happily add the SDK your security review banned, because they have never seen the decision. The context exists in Confluence. It just never reaches the work.

## What it does

Precedent keeps a **decision ledger**: each decision records the option chosen, the options rejected with the reason for each, the rationale, and an optional review-by date. It then checks work against that ledger wherever the work happens.

- **Confluence:** publish an ADR page, use Atlassian's Decision template, or type a `/decision` in meeting notes, and the decision lands in the ledger automatically. Design docs and RFCs get a byline item that flags any conflict with existing decisions.
- **Jira:** every new or edited issue is checked. If "Migrate customer login to Firebase Auth" contradicts DEC-1, the issue gets a red **1 conflict** status in its panel and one comment quoting the original reason ("No self-hosted option, so on-prem customers could not log in") with a link to the source.
- **Rovo:** the *Precedent* agent answers "why don't we use GraphQL for partners?", checks a proposal in plain language, records a new decision from a conversation, and lists open conflicts.
- **Coding agents (MCP):** Claude Code, Cursor and other MCP clients call `check-against-decisions` before they write code that adopts, replaces or removes a technology.
- **Teamwork Graph:** shows *who to ask* (owners and contributors of the decision's source page) and *whether code is already moving* (pull requests linked to the conflicting issue).

Decisions are not laws. On a conflict you can **follow the decision**, **mark the work as an intentional exception** with a note, or **propose a change**. A proposal enters the ledger as *proposed*; accepting it supersedes the old decision and keeps the history. Decisions past their review date are flagged as "time to revisit, not work around".

A **Decision Ledger** page in Jira and Confluence brings it together: open conflicts, every decision and its history, a "Try it" box for pasting any proposal, a backlog scan, settings, and one-click sample data so you can try it on an empty site in a minute.

## Who it's for

Any software team that writes its decisions down, and then has to live with them.

- **Tech leads and architects** who write ADRs and want them to matter after the meeting ends. Precedent turns the ADR they already wrote into a check that runs on every new issue.
- **Engineers picking up a ticket.** They learn that "evaluate MongoDB" was settled by an incident before they spend a sprint on it, not in code review.
- **New joiners** asking "why is it like this?". The answer, the rejected options and the person to ask are one question to Rovo away.
- **Security, platform and compliance teams** whose bans have to hold: no third-party analytics SDKs, no unsupported databases. Precedent surfaces the reason on the ticket, so people can follow it, record an exception, or challenge it in the open.
- **Teams using AI coding agents.** An agent has no memory of last year's architecture review. Over MCP, it checks the plan before it writes the code.

**Why now:** teams already record decisions in Confluence: Atlassian ships a Decision template and `/decision` items. At the same time, more code is written by agents that have never read those pages. Rovo and `rovo:mcp` make it possible to put the same ledger in front of people and agents.

## How it's different

Recording decisions is a solved problem. Getting new work to respect them is not.

| | Records decisions | Checks new work automatically | Says why, with the original reason | Where |
|---|---|---|---|---|
| Confluence Decision template and `/decision` items | Yes | No | On the page, if you find it | Confluence |
| Typical decision-log apps | Yes | No | In the log | Jira or Confluence |
| Asking Rovo or searching | No | Only if someone thinks to ask | Depends on what the search finds | Wherever you ask |
| **Precedent** | **Yes, imported from the pages you already have** | **Yes, every issue and page event** | **Yes, every finding names the option, the cue and the reason** | **Jira, Confluence, Rovo and coding agents** |

Three choices set it apart:
1. **It enforces where the work starts.** The check runs on the issue, before the sprint, instead of in a review after the code is written.
2. **It gives AI coding agents an institutional memory.** The same ledger answers Claude Code or Cursor over MCP, so an agent sees the security decision before it adds the banned SDK.
3. **A deterministic engine with language models on top.** Every event is checked without an LLM call, so the result is fast, free, repeatable and explainable. Rovo and MCP clients reason on top of those findings instead of guessing.

And decisions keep a lifecycle (record, check, intentional exception, propose, supersede, review-by), so the ledger stays true over time instead of becoming one more stale page.

## How I built it

Precedent is a single Forge app with Jira required and Confluence optional, so both products share one installation and one ledger. It runs entirely on Atlassian infrastructure: no servers of its own, no network calls outside Atlassian, and it is eligible for **Runs on Atlassian**.

- **Forge modules:** `jira:issueContext` (with a dynamic status lozenge), `jira:globalPage`, `confluence:contentBylineItem`, `confluence:globalPage`, `rovo:agent`, 7 `action` modules, `rovo:mcp`, product-event `trigger`s for issue and page create/update, and a daily `scheduledTrigger`.
- **UI:** Forge UI Kit (React).
- **Storage:** Forge Key-Value Store for decisions, check results, exceptions and a 30-day activity log.
- **Teamwork Graph:** curated queries `jiraWorkItemLinkedExternalPullRequests`, `confluencePageOwners` and `confluencePageContributors`, called as the user so results respect permissions.

**The matcher is deterministic, not an LLM call.** Every check, on every issue and page event, runs through a small explainable engine:
1. **Normalisation** with a curated alias table (postgres → PostgreSQL, k8s → Kubernetes, on-prem/self-hosted → onprem).
2. **Option matching** that tells "Firebase Auth" apart from "Firebase Cloud Messaging".
3. **Intent detection** from cue words: "migrate … to", "evaluate", "instead of", "remove", "replace X with Y", "set up", "we no longer use".
4. **Topic relevance:** TF-IDF cosine plus vocabulary coverage, boosted by labels and components.

Every finding carries the option, the cue, the original reason and an evidence snippet, so the app can explain itself and never invents a conflict. The language models (the Rovo agent, an MCP client) reason on top of these findings instead of guessing.

**Decision import** reads Atlassian Document Format directly. It recognises MADR and Nygard ADR headings, the Decision template's property and options tables, and inline decision items. A small sentence parser turns "Use Kafka instead of RabbitMQ because analytics needs replay" into chosen, rejected and rationale.

**Tests:** 57 unit and integration tests. They cover the engine and parsers, plus the full service flow against in-memory fakes of Forge storage and the Jira/Confluence APIs: event → comment → panel → exception → proposal → acceptance.

**Verified on a live site,** not only in tests:
- A backlog scan of the site's 30 existing issues produced no false conflicts.
- New issues about GraphQL and Amazon SQS each got exactly one comment, quoting the right decision.
- An ADR page published in Confluence was imported automatically, and a `/decision` item in a meeting-notes page became a ledger entry.
- A proposal made from a Jira issue was accepted in the ledger and superseded the old decision.
- The Rovo agent and Claude Code (over MCP) both answered from the ledger: an Amazon SQS plan and a Mixpanel plan came back as conflicts, with the original reasons.
- Opened from inside a Jira issue, the Rovo agent checked that issue with nothing pasted, and reported its conflict and the decision's overdue review.
- The Decision Ledger page works the same in Confluence, over the same shared ledger.

The architecture diagram is in the gallery.

## Challenges I ran into

- **Precision over recall.** A tool that cries wolf gets uninstalled. "Add GraphQL playground link to the docs" must not accuse anyone of reopening the REST decision. I added modifier detection (the option only qualifies another noun), weak and strong intent cues, and a rule that low-relevance matches become a question ("Check"), not a conflict.
- **Duplicate comments.** On the live site, Jira fired *created* and *updated* events for the same issue within milliseconds, and both runs commented. An atomic `FAIL_IF_EXISTS` claim in Forge storage makes the comment exactly-once.
- **Self-reference.** An issue that proposed a new decision was then flagged against its own proposal. Decisions are now excluded from checks on the issue or page they came from.
- **Preview platform features.** `rovo:mcp` and the Teamwork Graph API are in Preview, so every Teamwork Graph call degrades gracefully, and the app works without them.

## Accomplishments that I'm proud of

- A conflict found the moment an issue is created, explained in one sentence with the original reason and a link to the person to ask.
- One engine behind every surface. The same check runs on Jira events, Confluence pages, the ledger's "Try it" box, Rovo and MCP, so the answer is the same wherever you ask.
- A full decision lifecycle (record, check, exception, propose, supersede, review-by) instead of a static list of ADRs.

## What I learned

Forge's cross-product installs, product triggers, Rovo actions and `rovo:mcp` fit together better than I expected. One set of action handlers serves the in-product agent, Rovo Studio agents and external coding agents. The hard part of "AI for decisions" turned out to be deciding what *not* to flag.

## What's next for Precedent

- Bitbucket pull-request checks: comment on the PR, not just the issue.
- Decision scopes per project or component, and owners who get notified when a decision is challenged.
- Review-by reminders for decisions about to expire.
- Jira automation templates that run the Precedent agent on new epics.

## Built with
forge, forge-ui-kit, react, rovo-agents, rovo-mcp, teamwork-graph, forge-kvs, jira-cloud, confluence-cloud, javascript, vitest, esbuild

---

## Technology requirement (how it meets the requirement)

Precedent is a Forge app that integrates Jira, Confluence, Rovo and the Teamwork Graph:
- Jira issue context panel, global page and product triggers.
- Confluence byline item, global page and page triggers.
- A Rovo agent with 7 actions, exposed as 5 MCP tools via `rovo:mcp`.
- Teamwork Graph curated queries.

All data stays in Forge hosted storage.

## Testing instructions for judges

1. Use the install link to install into **both Jira and Confluence** on the same site. You need to be a site admin.
2. In Jira, open **Apps → Decision Ledger** and click **Load sample decisions** (the button is also in any issue's **Precedent** panel while the ledger is empty). This adds nine decisions for a fictional logistics SaaS, including a superseded one, a proposed one and one past its review date.
3. Create an issue: *"Migrate customer login to Firebase Auth"*. Within a few seconds Precedent comments with the original reason, and the issue's **Apps → Precedent** panel shows **1 conflict**.
4. In the panel, try **It's intentional** or **Propose a change**. Accept the proposal in the ledger's **Decisions** tab and the old decision becomes *Superseded*.
5. In Confluence, publish a page with headings **Status / Considered options / Decision**, or add a `/decision` item to any page. It appears in the ledger automatically; open the page's **Precedent** byline to see it.
6. Open **Rovo**, switch to the **Precedent** agent, and ask: *"We want to move order export jobs to Amazon SQS. Does that contradict any of our decisions?"*
7. MCP: an admin enables external tools for Precedent in Atlassian Administration, then run `claude mcp add --transport http precedent https://mcp.atlassian.com/forge/8cde0cc4-a4da-4ac1-af11-042895152865` and authenticate with `/mcp`.
