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

Two more questions, asked the same way:

| Question | What happens |
|---|---|
| **Fixed before?** | When a bug is filed, Precedent finds resolved bugs that look like the same one (shared error signatures, two-way text overlap) and says whether the fix held: a `Revert "…"` pull request, a reopening, or a regression link. The lozenge reads *Fix was reverted* when one did not. |
| **Related work** | When an epic is created or a plan / RFC page is published, Precedent finds open work in other teams' projects and spaces about the same thing, with owner, team, epic progress and linked pull requests. One click links the issues or mentions the owner. |

Both are computed as the app but shown as the viewer: only issue keys and scores are stored, and every title, owner and status is re-read with the viewer's permissions, so nobody learns about work they cannot open.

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
| "Store returns as documents in a document database" | **possible** with DEC-2: a category the team rejected MongoDB and DynamoDB from |
| "Evaluate Amplitude for driver funnels" | **possible** with DEC-4: an alternative to the chosen Snowplow |
| "A partner said they use GraphQL internally" | not a conflict: somebody else's choice |
| "Add Mixpannel to the onboarding funnel" | **possible** with DEC-4: reads the misspelling as Mixpanel and says so; a guessed spelling can ask, never accuse |
| "Expose the catalog over Graph-QL" | **conflict** with DEC-5: split or dashed names ("Graph-QL", "Mix panel") are the same name |

## Forge modules

- `jira:issueContext` (with a dynamic status lozenge) and `jira:globalPage` (Decision Ledger)
- `confluence:contentBylineItem` and `confluence:globalPage`
- `rovo:agent` *Precedent*, with 9 `action` modules (search, get, check, record, supersede, list conflicts, import page, find past fixes, find related work)
- `rovo:mcp` exposing 7 of those actions as MCP tools
- `trigger` on `avi:jira:created/updated:issue` (with `ignoreSelf`) and `avi:confluence:created/updated:page` (the app skips its own edits in code), plus a daily `scheduledTrigger` safety net
- `consumer` on an async events queue: backlog scans and Confluence imports in batches of 25, with live progress and Retry-After handling
- Teamwork Graph curated queries: `jiraWorkItemLinkedExternalPullRequests`, `confluencePageOwners`, `confluencePageContributors`
- Cross-product app: Jira required, Confluence optional, one shared ledger

## Install and try it (judges)

**[Install Precedent](https://developer.atlassian.com/console/install/8cde0cc4-a4da-4ac1-af11-042895152865?signature=AYABeFM5fVk0WagCSg2iMFMAr%2FYAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBJQO5921UMbFih8R36wPKbAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDGKZY1Ud5ruy2QAXkQIBEIA7kCqci9GgUUosiHyHljyunBecaK4mzFfYaizAAupFhK1fQ4W6gD7Dznt1ySwTEh%2FyvkFBOtGlCRKyvcAAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHjZhyMj%2BGyw%2Fo6H0e7Pcb2AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM%2BjtxG1byz%2FCN6K3TAgEQgDvKTsSt230zBIMDozjJXGl2bK2nDHma0cNLcL%2Bbko3Ypb1p8rVxpCEY14EoOFwLqnLsgsAv8Up6ptUW8gAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAYeNBpkkHiEncIHq3LTjtKsAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzw1GL5w1bAPvYSsQ8CARCAO3x0LsA4TDNeFGs%2B62Oc2Gidx9ARXEm40t5f4lem%2FDiDwKWByCrTZZZlWGil2abaoNDgpwCxadl3y%2B9cAgAAAAAMAAAQAAAAAAAAAAAAAAAAABlIgUfnq6sVdUr0f1%2FpdFD%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIdXjUI0neFWMDF7z3WfdsytaHdJ5%2Btra3RkER0U6Q9kAnXRHHXvQoM9WyJ9Ch6jV9Fmn1Y3O8RMNO%2Ft6wPPbds3GQ%3D&product=jira&product=confluence)**: production build, for Jira + Confluence. [Privacy policy](PRIVACY.md).

1. Open the installation link, click **Get app** and choose your site. **Tick the Confluence checkbox** under *Select any additional Atlassian apps*: it is unticked by default, and without it the Confluence parts (ADR import, byline, Confluence ledger page) are missing. You need to be a site admin of a site with both Jira and Confluence; the Teamwork Graph read scopes are approved as part of the install. The app shares one decision ledger across both products.
2. In Jira's sidebar, open **Apps → Decision Ledger** and click **Load sample decisions**, or click the same button in any issue's **Precedent** panel (open an issue, then **Apps → Precedent**). This adds nine decisions for a fictional logistics SaaS, including a superseded one, a proposed one and one past its review date.
3. Create an issue: *"Migrate customer login to Firebase Auth"*. Within about 20 seconds Precedent comments on the issue with the original reason, and the issue's Precedent panel shows **1 conflict**.
4. In the panel, try **It's intentional** (adds a note, clears the conflict) or **Propose a change** (creates a proposed decision; accept it in the ledger and the old one becomes superseded).
5. In Confluence, publish a page with the headings **Status**, **Considered options** (a bullet per option: `Option - reason`) and **Decision**, or add a `/decision` item to any page. It is imported into the ledger automatically; the page's **Precedent** byline shows it. In the ledger, **Try it** checks any text you type, **Scan open issues** checks the backlog, and **Import from Confluence** (under *Import & settings*) picks up pages that existed before the install.
6. Open Rovo chat and pick the **Precedent** agent (Rovo has to be active on the site; on a brand-new organisation it may not be yet): "Does this issue contradict any of our decisions?", "Why don't we use GraphQL for the partner API?", "Record a decision: use Terraform instead of Pulumi because the SRE team knows HCL".
7. MCP (coding agents): an admin enables external tools for the app in Atlassian Administration. Then, with Claude Code installed (`npm install -g @anthropic-ai/claude-code`), run `claude mcp add --transport http precedent https://mcp.atlassian.com/forge/8cde0cc4-a4da-4ac1-af11-042895152865`, start `claude`, sign in with `/mcp`, and ask it to check a plan against your team's decisions. The ledger's *Import & settings* tab shows the same command. Optionally drop [`skills/precedent/SKILL.md`](skills/precedent/SKILL.md) into your agent's skills folder so it checks before adopting, replacing or removing a technology.

## Run it yourself, from scratch

This deploys your own copy of Precedent, under your own Atlassian developer account.

### Prerequisites

- **Node.js 24.22.1 or later** (the app runs on Forge's `nodejs24.x` runtime, and Forge CLI 16 needs Node `^22.23.4`, `^24.22.1` or `>=26.12.1`). Check with `node --version`.
- **Git**.
- **An Atlassian account** and an [API token](https://id.atlassian.com/manage-profile/security/api-tokens) for the Forge CLI login.
- **An Atlassian Cloud site with Jira and Confluence** where you are a site admin. `forge site provision` creates a free developer demo site, or sign up for Jira Free and add Confluence Free. Rovo has to be active on the site for the agent; Atlassian only turns it on for organisations whose admin is on a verified business domain (not gmail.com and the like); the developer demo site from `forge site provision` had it in our testing.

### Steps

```bash
# 1. Forge CLI
npm install -g @forge/cli
forge --version                 # 16.x

# 2. Code and dependencies
git clone https://github.com/aaryannagda/codegeist-aaryan.git
cd codegeist-aaryan
npm ci

# 3. Check it works locally (no Atlassian account needed)
npm test                        # 176 unit + integration tests: engine, gates, page readers, full service flow with fakes
npm run eval                    # precision / recall / F1 of the matcher on 106 labelled cases, per sensitivity mode
npm run check                   # bundles the backend and the three UIs with esbuild, to catch import errors

# 4. Make it your own app
forge login                     # your Atlassian email + API token
forge register                  # "register an app you didn't create": creates your app and writes its id into manifest.yml
npm run lint                    # forge lint

# 5. Deploy and install (Jira first: it is the required product)
forge deploy -e development
forge install -e development --site <your-site>.atlassian.net --product jira
forge install -e development --site <your-site>.atlassian.net --product confluence
```

`forge register` and `forge install` ask you to accept the developer terms and to approve the app's permissions (listed under `permissions.scopes` in `manifest.yml`). `forge register` changes `app.id` in `manifest.yml`; keep that change local.

Then follow steps 2 to 7 of *Install and try it* on your site. The MCP command in the ledger's *Import & settings* tab uses your own app id.

### While developing

- `forge tunnel` runs the functions locally against your site, so code changes apply without a deploy.
- `forge logs -e development` shows function logs (triggers, resolvers, Rovo actions).
- After changing scopes or modules in `manifest.yml`, run `forge deploy` and then `forge install --upgrade`.

### Troubleshooting

| Symptom | Fix |
|---|---|
| The Forge CLI reports an unsupported Node version | Install Node 24.22.1 or later. |
| `npm ci` warns about install scripts for `esbuild` and `iframe-resizer` | Safe to ignore: npm 11+ blocks dependency install scripts by default, and the tests, bundles and deploys work without them. |
| No comment on a new issue | Wait up to 20 seconds, then check `forge logs`. The issue must contradict a decision that is *active*; superseded and deprecated ones are ignored. |
| Confluence ledger page says "App is not available" | The app is only installed in Jira: run the `--product confluence` install, or tick Confluence in the install dialog. |
| No **Precedent** agent in Rovo | Rovo is not active on the site (see Prerequisites). Everything else works without it. |

### Project layout

| Path | What is in it |
|---|---|
| `manifest.yml` | Forge modules, permissions, runtime and the cross-product setup |
| `src/index.js` | Entry point: exports every function handler named in the manifest |
| `src/engine/` | The matcher, similarity (BM25, word pairs), product categories, bug signatures, revert detection, overlap and page readers: pure functions with no Forge APIs, unit-tested |
| `src/services/` | Jira, Confluence and Teamwork Graph clients, decision import, the checker, past fixes, related work, permissions, queued jobs |
| `src/workers/` | The async-events consumer for queued scans and imports |
| `src/store/` | Forge storage (KVS): transactions, the compact matcher index, TTL'd results |
| `src/resolvers.js`, `src/frontend/` | UI Kit screens: issue panel, Decision Ledger, Confluence byline |
| `src/actions.js` | Rovo and MCP action handlers |
| `src/triggers.js` | Issue and page events, daily sync, issue status lozenge |
| `prompts/precedent.txt` | The Rovo agent's instructions |
| `skills/precedent/SKILL.md` | Skill for coding agents that use the MCP tools |
| `test/` | Vitest suites; `test/fixtures/` holds the golden evaluation (106 cases) and the Fixed before? and Related work gates (40 pairs each) |
| `scripts/eval.mjs` | `npm run eval` report |

## Limits and next steps

- Matching is lexical, with a curated alias table, spelling repair against the ledger's own option names and about 50 product categories. It understands technology and vendor choices well, and broad policy decisions ("no Friday deploys") less well; Rovo covers those conversationally.
- Quality gates run with the tests: conflict precision of 95% or more in every sensitivity mode on the golden cases; no hard-negative bug pair called "likely the same bug"; no near miss called related work.
- Revert pull requests come from Teamwork Graph, which runs only as a user: the panel and agents see them, the bug-created trigger sees reopenings and regression links only.
- Teamwork Graph and `rovo:mcp` are Forge Preview features; Precedent degrades gracefully when either is unavailable.
- Next (needs new scopes, so one bundled upgrade): a Teamwork Graph connector for decisions, Atlassian Teams and Goals, Bitbucket pull-request checks, an opt-in AI second opinion and review-by reminders.
