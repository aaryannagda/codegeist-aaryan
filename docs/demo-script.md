# Precedent: demo video shot list (target 4:15, hard limit 5:00)

Judges score presentation on three things: the video shows the app working end to end, it makes clear the problem, the audience and why it matters, and it is easy to follow. So: one story, real clicks, no slides after the first 20 seconds.

**Story:** a team made decisions → someone proposes work that contradicts one → Precedent catches it where the work happens → the team either follows the decision or changes it knowingly → and AI agents get the same memory.

---

## Before you record (10 minutes)

- [ ] Record at **1920×1080**, with the browser zoom at **125%** so judges can read the text. Hide the bookmarks bar.
- [ ] Turn on Windows **Do not disturb**; close Slack, email and anything else that pops up.
- [ ] In Jira, dismiss the **Quickstart** panel and any "How we use Jira" tour, so they don't pop up mid-take.
- [ ] Open these tabs, in order:
  1. Decision Ledger: `https://one-atlas-vuzx.atlassian.net/jira/apps/8cde0cc4-a4da-4ac1-af11-042895152865/0028e544-86a3-4ef9-ab35-b88a806c5d26`
  2. ADR page: `https://one-atlas-vuzx.atlassian.net/wiki/spaces/ENGS/pages/3276801/ADR-014+Background+job+queue`
  3. Pre-filled Jira create form (story in PLAT, Mixpanel; your shot 2 issue):
     `https://one-atlas-vuzx.atlassian.net/secure/CreateIssueDetails!init.jspa?pid=10008&issuetype=10022&summary=Add+Mixpanel+to+the+driver+app+onboarding+funnel&description=Growth+wants+funnel+analytics+for+driver+onboarding.+Proposal%3A+add+the+Mixpanel+SDK+to+the+driver+app.`
  4. PLAT-33510 (GraphQL, review due): `https://one-atlas-vuzx.atlassian.net/browse/PLAT-33510`
  5. Terminal with Claude Code, with the `precedent` MCP server connected (only if the MCP test worked)
- [ ] Do one dry run of shot 2. The comment takes 5–20 seconds to appear, so know where you'll cut.
- [ ] Recording tools: **OBS Studio** (free), or Windows **Snipping Tool → Record**. For editing and cutting waits, use **Clipchamp** (it comes with Windows).

---

## Shot list

| # | Time | Screen | Action | Voiceover (say it in your own words) |
|---|---|---|---|---|
| 1 | 0:00–0:20 | Title card: Precedent icon + "Your team already decided. Now the work knows." | none | "Every team makes the same decision twice. We pick Postgres over Mongo after an incident, or ban a tracking SDK after a security review, and six months later a ticket quietly undoes it. Nobody remembers why. And AI coding agents never knew in the first place." |
| 2 | 0:20–0:50 | **Ledger → Decisions tab** | Scroll the list; open **DEC-4** ("No third-party analytics SDKs") | "Precedent is a Forge app that keeps a decision ledger: what we chose, what we rejected, and why. Decisions come straight from Confluence ADRs, the Decision template, or a /decision in meeting notes." |
| 3 | 0:50–1:10 | **ADR-014** page, then **Ledger → DEC-10** detail | Click the **Precedent** byline; then open DEC-10 and point at *Who to ask* | "I published this ADR, and Precedent imported it automatically: BullMQ chosen, SQS and Celery rejected, with the reasons. And from the Teamwork Graph it knows who to ask: the page's owners." |
| 4 | 1:10–1:50 | **Pre-filled create form** | Click **Create**. Cut the wait. The issue opens with **Precedent's comment** | "Now the moment that matters. Someone proposes adding Mixpanel to the driver app. Before anyone reviews it, Precedent has checked it: this conflicts with DEC-4, rejected because it sends device IDs to a third party and failed two security reviews." |
| 5 | 1:50–2:20 | Same issue: **Apps → Precedent** panel | Expand the panel. Hover over the evidence snippet and chosen/rejected | "The panel shows the evidence and the original decision. For decisions that come from Confluence, it also shows who to ask, the page's owners, pulled from the Teamwork Graph. It's not a blocker. I can follow the decision, mark this as an intentional exception, or propose a change." |
| 6 | 2:20–2:50 | Click **Propose a change** → fill one line → **Submit**. Then **Ledger → DEC-12** detail (History: DEC-10 *Superseded*) | Show the proposal, then the accepted DEC-12 and its history | "Proposals go into the ledger. Accept one, and the old decision is superseded, with the history kept. Here's one I accepted earlier: SQS replaced BullMQ once our last on-prem customer moved to SaaS." |
| 7 | 2:50–3:10 | **PLAT-33510** (GraphQL) | Show the panel: **Conflict** + **Review due** | "And when a decision is past its review date, Precedent says so. Maybe it's time to revisit the decision rather than work around it." |
| 8 | 3:10–3:35 | **Rovo** → Precedent agent | Ask: *"Why don't we use GraphQL for the partner API?"* | "In Rovo, the Precedent agent answers why-questions with the original reasons, records new decisions from a conversation, and lists open conflicts. Its actions are reusable by any Rovo agent." |
| 9 | 3:35–4:05 | **Claude Code** terminal | Prompt: *"Add the Mixpanel SDK to the driver app. Check our team decisions with precedent first."* → tool call → it stops and cites DEC-4 | "And the same tools are exposed over MCP. A coding agent checks with Precedent before it writes code, and stops to ask instead of shipping the SDK your security review banned." |
| 10 | 4:05–4:15 | **Ledger → Conflicts** tab, then closing card | Click **Scan open issues** | "One engine behind every surface, explainable and deterministic, running entirely on Atlassian. Precedent: your team already decided; now the work knows." |

**If the MCP test hasn't worked by recording day,** replace shot 9 with the ledger's **Try it** tab. Paste "Add the Mixpanel SDK to the driver app", show the result, and say "this is the same check the MCP tools expose to coding agents". Don't claim the MCP bonus on Devpost unless shot 9 is real.

---

## After recording
- Cut every wait longer than 2 seconds. Speed up the issue-creation wait in shot 4 (a quick cut is fine).
- Add captions if you can (Clipchamp → Auto captions). Judges often watch on mute.
- Upload to YouTube as **Public** (not Unlisted, unless Devpost allows it). Title: *Precedent: decision ledger for Jira, Confluence, Rovo and MCP (Codegeist 2026)*.
- Paste the link into `docs/devpost.md` and the Devpost form.

## Gallery images for Devpost
`docs/screenshots/`, in this order:
1. `03-issue-conflict.jpg`: the hero shot (warning comment and conflict panel)
2. `05-rovo-agent.jpg`: the Rovo agent explaining DEC-5
3. `02-ledger-decisions.jpg`: the Decision Ledger
4. `04-confluence-byline.jpg`: auto-import from meeting notes
5. `06-decision-history.jpg`: supersession and history
6. `01-ledger-conflicts.jpg`: open conflicts and activity
