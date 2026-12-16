# Precedent

**Your team already decided. Precedent makes sure the work knows.**

![A Jira issue flagged by Precedent: the comment and panel quote the decision it contradicts and the original reason](docs/screenshots/03-issue-conflict.jpg)

Teams make decisions: "self-host Keycloak because 40% of enterprise customers run on-prem", "no third-party analytics SDKs in the mobile app", "PostgreSQL, not MongoDB, because INC-118 lost writes". Six months later someone opens a ticket to migrate login to Firebase Auth, and nobody remembers why that was ruled out. AI coding agents make it worse: they will happily add the SDK your security review banned, because they have never seen the decision.

Precedent is an Atlassian Forge app that turns decisions into a living ledger and checks work against it **where the work happens**:

| Where | What happens |
|---|---|
| **Jira** | Every new or edited issue is checked automatically. Conflicts show on the issue (panel + status lozenge) and get one explanatory comment, with the original rejection reason and a link to the source. |
| **Confluence** | ADR pages, Atlassian's Decision template and `/decision` items in meeting notes are imported into the ledger automatically. Design docs and RFCs are checked against existing decisions (byline item). |
| **Rovo** | The *Precedent* agent answers "why did we…?", checks proposals, records decisions and proposes superseding ones. Its actions are reusable by any Rovo agent. |
| **Coding agents (MCP)** | Claude Code, Cursor and other MCP clients call `check-against-decisions` before they start work that adopts, replaces or removes a technology. |
| **Teamwork Graph** | Shows *who to ask* (owners/contributors of the decision's source page) and *whether code is already moving* (pull requests linked to the conflicting issue). |

Decisions are not blockers. Precedent makes sure a change is made knowingly: follow the decision, mark the work as an intentional exception (with a note), or propose superseding the decision, which goes through the ledger as a *proposed* decision until someone accepts it.

## Who it's for

- **Tech leads and architects** who write ADRs and want them to matter after the meeting.
- **Engineers picking up a ticket**, who learn the history before the sprint, not in code review.
- **New joiners** asking "why is it like this?"
- **Security, platform and compliance teams** whose bans need to hold, with exceptions recorded in the open.
- **Teams using AI coding agents**, which have no memory of past decisions until Precedent gives them one over MCP.

## How it works

![How Precedent works: decisions come in from Confluence, Jira and agents; a Forge app keeps the ledger and runs the matching engine; findings show up in Jira, Confluence, the Decision Ledger, Rovo and coding agents](docs/architecture.png)

The matcher is deterministic and explainable: every finding names the option, the cue word that set the intent, the original rejection reason and a snippet of the text. It runs on every event with no LLM call, so it is fast, free and never hallucinates a conflict. Language models (Rovo, the MCP client) reason on top of these findings.

Examples from the test-suite (sample ledger):

| Text | Result |
|---|---|
| "Migrate customer login to Firebase Auth" | **conflict** with DEC-1: adopts a rejected option ("migrate to") |
| "Remove Kafka from the checkout path and call inventory over HTTP" | **conflict** with DEC-3: moves away from the chosen option |
| "Expose shipment tracking to partners over GraphQL" | **conflict** with DEC-5, and DEC-5 is past its review date, so the panel suggests revisiting it |
| "Use Keycloak instead of Firebase Auth for the partner portal" | **aligned** with DEC-1 |
| "Add GraphQL playground link to internal docs" | **possible** only: GraphQL is a modifier and the topic is off |
| "Use Firebase Cloud Messaging for push notifications" | not a conflict: partial match, unrelated topic |

## Forge modules

- `jira:issueContext` (with a dynamic status lozenge) and `jira:globalPage` (Decision Ledger)
- `confluence:contentBylineItem` and `confluence:globalPage`
- `rovo:agent` *Precedent*, with 7 `action` modules (search, get, check, record, supersede, list conflicts, import page)
- `rovo:mcp` exposing 5 of those actions as MCP tools
- `trigger` on `avi:jira:created/updated:issue` and `avi:confluence:created/updated:page` (with `ignoreSelf`), plus a daily `scheduledTrigger` safety net
- Teamwork Graph curated queries: `jiraWorkItemLinkedExternalPullRequests`, `confluencePageOwners`, `confluencePageContributors`
- Cross-product app: Jira required, Confluence optional, one shared ledger

## Install and try it (judges)

**[Install Precedent](https://developer.atlassian.com/console/install/8cde0cc4-a4da-4ac1-af11-042895152865?signature=AYABeFM5fVk0WagCSg2iMFMAr%2FYAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBJQO5921UMbFih8R36wPKbAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDGKZY1Ud5ruy2QAXkQIBEIA7kCqci9GgUUosiHyHljyunBecaK4mzFfYaizAAupFhK1fQ4W6gD7Dznt1ySwTEh%2FyvkFBOtGlCRKyvcAAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHjZhyMj%2BGyw%2Fo6H0e7Pcb2AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM%2BjtxG1byz%2FCN6K3TAgEQgDvKTsSt230zBIMDozjJXGl2bK2nDHma0cNLcL%2Bbko3Ypb1p8rVxpCEY14EoOFwLqnLsgsAv8Up6ptUW8gAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAYeNBpkkHiEncIHq3LTjtKsAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzw1GL5w1bAPvYSsQ8CARCAO3x0LsA4TDNeFGs%2B62Oc2Gidx9ARXEm40t5f4lem%2FDiDwKWByCrTZZZlWGil2abaoNDgpwCxadl3y%2B9cAgAAAAAMAAAQAAAAAAAAAAAAAAAAABlIgUfnq6sVdUr0f1%2FpdFD%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIdXjUI0neFWMDF7z3WfdsytaHdJ5%2Btra3RkER0U6Q9kAnXRHHXvQoM9WyJ9Ch6jV9Fmn1Y3O8RMNO%2Ft6wPPbds3GQ%3D&product=jira&product=confluence)**: production build, for Jira + Confluence. [Privacy policy](PRIVACY.md).

1. Open the installation link, click **Get app** and choose your site. **Tick the Confluence checkbox** under *Select any additional Atlassian apps*: it is unticked by default, and without it the Confluence parts (ADR import, byline, Confluence ledger page) are missing. You need to be a site admin of a site with both Jira and Confluence; the Teamwork Graph read scopes are approved as part of the install. The app shares one decision ledger across both products.
2. In Jira, open **Apps → Decision Ledger** and click **Load sample decisions**, or click the same button in any issue's **Precedent** panel (nine decisions for a fictional logistics SaaS, including a superseded one, a proposed one and one past its review date).
3. Create an issue: *"Migrate customer login to Firebase Auth"*. Within a few seconds the Precedent panel shows **1 conflict**, and Precedent comments on the issue with the original reason.
4. In the panel, try **It's intentional** (adds a note, clears the conflict) or **Propose a change** (creates a proposed decision; accept it in the ledger and the old one becomes superseded).
5. In the ledger, use **Try it** to paste any proposal, **Scan open issues** to check the backlog, and **Import from Confluence** after creating an ADR page or a page with a `/decision` item.
6. Open Rovo chat and pick the **Precedent** agent (Rovo has to be active on the site; on a brand-new organisation it may not be yet): "Does this issue contradict any of our decisions?", "Why don't we use GraphQL for the partner API?", "Record a decision: use Terraform instead of Pulumi because the SRE team knows HCL".
7. MCP: enable external tools for the app in Atlassian Administration, then `claude mcp add --transport http precedent https://mcp.atlassian.com/forge/<app-id>` (the ledger's *Import & settings* tab shows the exact command). Drop [`skills/precedent/SKILL.md`](skills/precedent/SKILL.md) into your agent's skills folder.

## Develop

```bash
npm install
npm test            # 59 unit + integration tests (engine, ADF readers, full service flow with fakes)
forge login
forge register      # first time only: creates the app and writes app.id into manifest.yml
forge deploy
forge install --site <your-site>.atlassian.net --product jira
forge install --site <your-site>.atlassian.net --product confluence
```

Code map: `src/engine` (pure, tested matcher and parsers), `src/services` (Jira/Confluence/Teamwork Graph clients, ingestion, checker), `src/store` (KVS), `src/resolvers.js` (UI), `src/actions.js` (Rovo/MCP), `src/triggers.js`, `src/frontend` (UI Kit).

## Limits and next steps

- Matching is lexical with a curated alias table. It understands technology and vendor choices well, and broad policy decisions ("no Friday deploys") less well; Rovo covers those conversationally.
- Teamwork Graph and `rovo:mcp` are Forge Preview features; Precedent degrades gracefully when either is unavailable.
- Next: Bitbucket pull-request checks, per-project decision scopes, and decision expiry reminders.
