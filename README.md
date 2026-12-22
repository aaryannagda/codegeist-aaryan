# Precedent

**Your team already decided. Precedent makes sure the work knows.**

Precedent is an Atlassian Forge app. It keeps a ledger of the decisions your team has made, and checks new work against them: Jira issues, Confluence pages, Bitbucket pull requests, Rovo chats and AI coding agents.

![A Jira issue flagged by Precedent: the comment and panel quote the decision it contradicts and the original reason](docs/screenshots/03-issue-conflict.jpg)

*Someone opens a ticket that goes against an old decision. Within seconds, Precedent comments with the decision and the original reason.*

**For judges:** [try it in five minutes](#try-it-in-five-minutes) · [how it works](#how-it-works) · [what we tested](#testing) · [what is not finished](#limits)

## The problem

A team picks PostgreSQL over MongoDB after an outage, or bans an analytics SDK after a security review. The reason goes into a Confluence page, and everyone moves on.

Six months later, a new ticket says "move orders to MongoDB". Nobody remembers the outage. The decision gets argued again, or quietly undone.

AI coding agents make this worse. They will add the banned SDK, because nobody showed them the decision.

Writing decisions down is already easy. Getting new work to respect them is the hard part, and that is what Precedent does.

## What it does

| Where | What Precedent does |
|---|---|
| **Confluence** | Reads decisions from the pages you already write: decision records (ADRs), Atlassian's Decision template and `/decision` items. Also checks design docs against earlier decisions. |
| **Jira** | Checks every new or edited issue. A conflict shows in the issue's panel and gets one comment with the original reason. |
| **Bitbucket** | Checks each pull request. Adding a library the team rejected, or removing one it chose, fails a merge check. Needs a small [companion app](bitbucket/README.md). |
| **Rovo** | The *Precedent* agent answers "why did we…?", checks a plan and records new decisions. |
| **AI coding agents** | Claude Code, Cursor and other MCP clients can ask Precedent before they write code. |

**Precedent guides, it does not dictate.** On a conflict you can:

- **follow** the decision,
- mark the work as an **intentional exception**, with a note, or
- **propose a change**. If the team accepts it, the new decision replaces the old one and the history is kept.

Precedent keeps its own warnings honest. When the issue is closed, changed or marked intentional, or the decision is replaced, it rewrites its comment to say the conflict is resolved, and why.

**Not every decision is for everyone.** When you add or edit a decision, *Applies to* can limit it to Jira issues in certain projects, or with certain components or labels. A rule for the mobile team then stays out of the billing team's tickets.

It also helps with the work around decisions:

| Feature | What it tells you |
|---|---|
| **Fixed before?** | This new bug looks like one you already fixed, and whether that fix held or was reverted. |
| **Related work** | Another team already has an open epic or plan about the same thing: who owns it and how far along it is. |
| **Review reminders** | A decision is due for review. Precedent opens one Jira task for its owner. |
| **JQL and Automation** | `precedentVerdict = conflict` works in any filter or dashboard. There are [five Automation recipes](automation/README.md) to copy. |
| **AI second opinion** (off by default) | For rules that name no product, like "no production deploys on Fridays", an Atlassian-hosted Claude model can suggest a closer look. |

**Who it is for:** tech leads who write decision records, engineers picking up a ticket, new joiners asking "why is it like this?", security and platform teams whose rules have to hold, and any team that lets AI agents write code.

## Try it in five minutes

You need to be an admin of an Atlassian site with **Jira and Confluence**.

**[Install Precedent](https://developer.atlassian.com/console/install/8cde0cc4-a4da-4ac1-af11-042895152865?signature=AYABeFM5fVk0WagCSg2iMFMAr%2FYAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBJQO5921UMbFih8R36wPKbAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDGKZY1Ud5ruy2QAXkQIBEIA7kCqci9GgUUosiHyHljyunBecaK4mzFfYaizAAupFhK1fQ4W6gD7Dznt1ySwTEh%2FyvkFBOtGlCRKyvcAAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHjZhyMj%2BGyw%2Fo6H0e7Pcb2AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM%2BjtxG1byz%2FCN6K3TAgEQgDvKTsSt230zBIMDozjJXGl2bK2nDHma0cNLcL%2Bbko3Ypb1p8rVxpCEY14EoOFwLqnLsgsAv8Up6ptUW8gAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAYeNBpkkHiEncIHq3LTjtKsAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzw1GL5w1bAPvYSsQ8CARCAO3x0LsA4TDNeFGs%2B62Oc2Gidx9ARXEm40t5f4lem%2FDiDwKWByCrTZZZlWGil2abaoNDgpwCxadl3y%2B9cAgAAAAAMAAAQAAAAAAAAAAAAAAAAABlIgUfnq6sVdUr0f1%2FpdFD%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIdXjUI0neFWMDF7z3WfdsytaHdJ5%2Btra3RkER0U6Q9kAnXRHHXvQoM9WyJ9Ch6jV9Fmn1Y3O8RMNO%2Ft6wPPbds3GQ%3D&product=jira&product=confluence)** · [Privacy policy](PRIVACY.md)

| Step | Do this | You should see |
|---|---|---|
| **1. Install** | Open the link, choose **Get app** and pick your site. **Tick the Confluence checkbox**: it is off by default. | **Decision Ledger** under **Apps** in Jira |
| **2. Load sample decisions** | In Jira, open **Apps → Decision Ledger** and choose **Load sample decisions**. | Nine decisions from a made-up logistics company |
| **3. Cause a conflict** | Create an issue called *"Migrate customer login to Firebase Auth"*. | In about 20 seconds, a comment explaining why Firebase Auth was rejected. The issue's **Precedent** panel shows **1 conflict** |
| **4. Respond to it** | In the panel, choose **It's intentional** or **Propose a change**. | The conflict clears, or your proposal waits in the ledger's **Decisions** tab for someone to accept it |
| **5. Use your own words** | In the ledger, open **Try it** and type anything, such as *"Use Keycloak instead of Firebase Auth for the partner portal"*. | An instant answer. This one *follows* the decision, so it is not flagged |

### More to try

- **Confluence:** publish a page with the headings **Status**, **Considered options** (one bullet each, as `Option - reason`) and **Decision**, or add a `/decision` item to any page. It appears in the ledger on its own.
- **Rovo:** open Rovo chat, choose the **Precedent** agent and ask *"Why don't we use GraphQL for the partner API?"* Rovo must be active on your site, which may not be the case on a brand-new one.
- **JQL:** search issues for `precedentVerdict = conflict`.
- **Review reminders:** in **Import & settings**, enter a project key under *Review reminders*, save, then choose **Open review tasks now**. The sample ledger has one overdue decision.
- **Coding agents:** an admin allows external tools for Precedent in Atlassian Administration. Then run the command below, start `claude`, sign in with `/mcp` and ask it to check a plan against your team's decisions.

  ```bash
  claude mcp add --transport http precedent https://mcp.atlassian.com/forge/8cde0cc4-a4da-4ac1-af11-042895152865
  ```

  The optional [skill file](skills/precedent/SKILL.md) teaches an agent to ask before it adopts, replaces or removes a technology.
- **Bitbucket:** the companion app has no public install link yet. To try it, deploy it to your own team workspace with the [Bitbucket guide](bitbucket/README.md).

## How it works

![How Precedent works: decisions come in from Confluence, Jira and agents; a Forge app keeps the ledger and runs the matching engine; findings show up in Jira, Confluence, Bitbucket, Rovo, coding agents and the Decision Ledger](docs/architecture.png)

1. **Decisions come in** from Confluence pages, Jira proposals and agents. Each one records what was chosen, what was rejected, and why.
2. **Work is checked** when an issue, page or pull request is created or changed.
3. **The answer appears where the work is**, with the original reason.

**A check does not need an AI model.** Precedent looks for three things in the text: which product it names, what it wants to do with it ("migrate to", "instead of", "remove"), and whether the topic fits. So a check is quick, costs nothing per use, and gives the same answer every time. Every finding points to the words that caused it. Rovo and coding agents then reason on top of those findings.

These examples use the sample decisions, and you can paste them into **Try it**:

| Text | Answer | Why |
|---|---|---|
| "Migrate customer login to Firebase Auth" | **Conflict** | Adopts an option the team rejected |
| "Remove Kafka from the checkout path and call inventory over HTTP" | **Conflict** | Drops the option the team chose |
| "Expose shipment tracking to partners over GraphQL" | **Conflict** | Rejected, but that decision is overdue for review, so Precedent suggests revisiting it |
| "Use Keycloak instead of Firebase Auth for the partner portal" | **Aligned** | Follows the decision |
| "Evaluate Amplitude for driver funnels" | **Possible** | Competes with the chosen tool, so it asks and does not accuse |
| "Add Mixpannel to the onboarding funnel" | **Possible** | Reads the typo as Mixpanel, and says so. A guess never becomes a conflict |
| "Use Firebase Cloud Messaging for push notifications" | Not a conflict | A different Firebase product, on a different topic |
| "A partner said they use GraphQL internally" | Not a conflict | Somebody else's choice |

Pull requests work the same way. If `package.json` swaps `pg` for `mongoose`, Precedent reads it as "adopt MongoDB, remove PostgreSQL".

**Private work stays private.** The conflict list, "Fixed before?" and "Related work" only show issues and pages the viewer can open themselves. The same goes for answers to Rovo and coding agents.

## Built on Atlassian

| Platform feature | How Precedent uses it |
|---|---|
| **Rovo agent** | One agent with nine actions: search, get, check, record and supersede decisions, list conflicts, import a page, find past fixes, find related work. Any Rovo agent can reuse them. |
| **Atlassian MCP** (`rovo:mcp`) | Seven of those actions as tools for coding agents, plus an open-source [skill file](skills/precedent/SKILL.md). |
| **Teamwork Graph** | Who to ask about a decision, pull requests linked to an issue, and the teams, goals and deployments around related work. |
| **Jira** | Issue panel with a live status, the Decision Ledger page, event triggers, and an issue property you can search with JQL. |
| **Confluence** | A check in the page byline, the same ledger page, and event triggers. |
| **Bitbucket** | A merge check and a workspace settings page. This is a separate app because Forge does not allow Bitbucket workspace permissions in the same app as Jira and Confluence. |
| **Forge** | Hosted storage, a queue for large scans, a daily sync, and Forge LLMs for the optional second opinion. Precedent has no servers of its own. |

<details>
<summary>Exact Forge modules and Teamwork Graph queries</summary>

- `jira:issueContext` (with a dynamic status lozenge), `jira:globalPage`, `jira:entityProperty`
- `confluence:contentBylineItem`, `confluence:globalPage`
- `rovo:agent`, nine `action` modules, `rovo:mcp`
- `trigger` on issues and pages created or updated, `scheduledTrigger` (daily), `consumer` (queued scans and imports)
- `llm` (Claude models through Forge LLMs), used only by the second opinion
- `webtrigger`, called by the companion app
- Companion app: `bitbucket:mergeCheck`, `bitbucket:workspaceSettingsMenuPage`
- Teamwork Graph queries: `jiraWorkItemLinkedExternalPullRequests`, `confluencePageOwners`, `confluencePageContributors`, `atlassianTeamsBySpace`, `jiraWorkItemGoals`, `atlassianGoalUpdates`, `jiraWorkItemDevelopmentArtifacts`

</details>

## Testing

**Automated tests:** 243 unit and integration tests cover the matching engine, the page readers and the full path from a new issue to a comment, an exception, a proposal and its acceptance.

**Matching quality:** 106 labelled examples, run with `npm run eval`. At the default sensitivity:

| Measure | Result |
|---|---|
| Examples answered as expected | 104 of 106 |
| Flagged as a conflict and really a conflict | 100% |
| Real conflicts flagged as a conflict | 95.7% |

The two misses were still flagged, as "possible" instead of "conflict". We wrote these examples ourselves, so they protect against regressions. They do not prove accuracy on every team's writing.

**Checked on live Atlassian sites,** with test issues, pages and pull requests:

- **Decisions:** issue comments and the panel, importing Confluence pages, the ledger, the Rovo agent, the MCP tools from Claude Code, JQL, review reminders and a scan of 2,000 issues. Closing an issue, or retiring a decision, resolved the comment within ten seconds.
- **Pull requests:** one titled "Move orders to MongoDB" and one that only added `cypress` to `package.json` both failed the check. One that added a harmless library passed.
- **Fixed before?:** a new report of the same crash, in different words, was matched to the old bug. Precedent showed *Fix was reverted* after its fix was rolled back in Bitbucket. A different checkout bug was not matched.
- **Related work and the Teamwork Graph:** a matching epic in another project and its owner, linked pull requests, a goal and its *at risk* status, and the owners of a decision's page.

**Tested only with simulated data:**

- Deployments and Atlassian teams from the Teamwork Graph. Atlassian accepts the queries, but our test sites have no such data.
- The AI second opinion, which is off by default.

## Limits

- **It reads words, not meaning.** It is strong on technologies and vendors, with about 50 product categories built in. It is weaker on broad rules like "no Friday deploys", which only show as *related* unless the AI second opinion is on.
- **Pull request checks read the title, the description and dependency files, not source code.** A new `import` without a dependency change is not seen.
- **Blocking a merge needs Bitbucket Premium.** On other plans the check fails visibly but does not stop the merge.
- **A backlog scan covers the 2,000 most recently updated open issues.** New and edited issues are always checked.
- **"Applies to" limits cover Jira issues only.** Confluence pages, pull requests and text you type in are checked against every decision.
- **Look-back windows:** "Fixed before?" searches two years of fixes and "Related work" the last 90 days. You can change both in the settings.
- **Deleting a decision is permanent,** and the page it came from will not bring it back unless someone imports that page again. Deprecate a decision instead to keep its history.
- **Decisions are not in Rovo Search yet.** The Teamwork Graph connector for this is written and tested, but turned off: it needs Atlassian's connector early access ([details](#teamwork-graph-connector)).
- **Not in the *Runs on Atlassian* program,** because the Bitbucket check accepts calls from outside the app ([details](#runs-on-atlassian)).
- **Some building blocks are Forge previews:** Teamwork Graph, `rovo:mcp` and Forge LLMs. If one is unavailable, Precedent leaves that part out and keeps working.

## For developers

Everything below is for running your own copy. Judges can stop here.

### Check it on your computer

No Atlassian account needed. Use **Node.js 24.22.1 or later**.

```bash
git clone https://github.com/aaryannagda/codegeist-aaryan.git
cd codegeist-aaryan
npm ci
npm test             # 243 unit and integration tests
npm run eval         # matching quality on 106 labelled examples
npm run typecheck    # types of the shared data contracts
npm run check        # bundles the backend and the three screens, to catch import errors
```

### Deploy your own copy

You need an [Atlassian API token](https://id.atlassian.com/manage-profile/security/api-tokens) for the Forge CLI, and a site with Jira and Confluence where you are an admin. `forge site provision` creates a free developer site.

```bash
npm install -g @forge/cli       # version 16
forge login                     # your Atlassian email and API token
forge register                  # creates your own app and writes its id into manifest.yml
npm run lint
forge deploy -e development
forge install -e development --site <your-site>.atlassian.net --product jira
forge install -e development --site <your-site>.atlassian.net --product confluence
```

`forge register` and `forge install` ask you to accept the developer terms and approve the permissions listed in `manifest.yml`. Keep the changed `app.id` local. Install Jira first: it is the required product.

Then follow [Try it in five minutes](#try-it-in-five-minutes) from step 2. For coding agents, copy the command from the ledger's **Import & settings** tab, because it uses your own app id.

### Optional features

All of these are set in the ledger's **Import & settings** tab.

| Feature | How to turn it on |
|---|---|
| **Review reminders** | Enter the project key where review tasks should go. Set an owner on each decision so the task is assigned. |
| **AI second opinion** | A Jira admin turns it on and picks a model: Claude Opus 5.5 (default), Sonnet 5.5 or Haiku 5.5. Usage is billed to the site, and the tab shows this month's use. An answer counts only if it quotes both the ticket and the decision word for word, and it can never raise a conflict or post a comment. |
| **Bitbucket checks** | Deploy the companion app, create a key here and paste it into Bitbucket. See the [Bitbucket guide](bitbucket/README.md). |
| **JQL and Automation** | On by default. After an upgrade, run **Scan open issues** once so older issues are included. See the [recipes](automation/README.md). |

### Teamwork Graph connector

This would put every decision into the Teamwork Graph, so Rovo Search could answer "why did we pick Kafka?" from the ledger. The code is in `src/services/graphConnector.js`, with tests. It is **not in `manifest.yml`**, because Atlassian rejects the `graph:connector` module at deploy time ("No baseUrl provided in context"). We believe that is because the app is not in the connector early access programme.

<details>
<summary>How to turn it on once your app is enrolled</summary>

Add this under `modules:`, add the three scopes under `permissions.scopes`, deploy, and run `forge install --upgrade`:

```yaml
  graph:connector:
    - key: precedent-decisions-connector
      name: Precedent decisions
      icons:
        light: https://raw.githubusercontent.com/aaryannagda/codegeist-aaryan/main/assets/icons/precedent-128.png
        dark: https://raw.githubusercontent.com/aaryannagda/codegeist-aaryan/main/assets/icons/precedent-128.png
      objectTypes:
        - atlassian:document
      capabilities:
        replicatesPermissions: false
        syncFidelity: mirror
        supportsIncrementalSync: true
      datasource:
        onConnectionChange:
          function: graph-connection-change
  function:
    - key: graph-connection-change          # add to the existing function list
      handler: index.onGraphConnectionChange
# permissions.scopes: write:object:jira, read:object:jira, delete:object:jira
```

A site admin then connects *Precedent decisions* under Atlassian Administration → Apps → Connected apps → Precedent → Connections. Precedent sends the whole ledger, then each change as it happens, and the daily job re-sends anything missed.

</details>

### Runs on Atlassian

The web trigger for Bitbucket checks accepts calls from outside, which takes the app out of the *Runs on Atlassian* program. If that badge matters more to you than Bitbucket checks, delete the `webtrigger` module and the `pr-check` function from `manifest.yml`. Nothing else depends on them.

### Working on the code

- `forge tunnel` runs the functions on your computer against your site, so changes apply without a deploy.
- `forge logs -e development` shows the function logs.
- After changing scopes or modules in `manifest.yml`, run `forge deploy`, then `forge install --upgrade`.

<details>
<summary>Troubleshooting</summary>

| Symptom | Fix |
|---|---|
| The Forge CLI reports an unsupported Node version | Install Node 24.22.1 or later. Forge CLI 16 needs `^22.23.4`, `^24.22.1` or `>=26.12.1`. |
| `npm ci` warns about install scripts for `esbuild` and `iframe-resizer` | Safe to ignore. The tests, bundles and deploys work without them. |
| No comment on a new issue | Wait 20 seconds, then check `forge logs`. The issue must contradict an *active* decision. |
| The Confluence ledger page says "App is not available" | The app is only installed in Jira. Run the `--product confluence` install, or tick Confluence in the install dialog. |
| No **Precedent** agent in Rovo | Rovo is not active on the site. Atlassian only turns it on for organisations whose admin uses a verified business domain (not gmail.com). A site from `forge site provision` had it in our testing. |
| No team, goal or deployment on related work | These come from the Teamwork Graph. Run `forge install --upgrade` after deploying, and connect GitHub, Bitbucket or a CI/CD tool to Jira for deployments. |
| `precedentVerdict` is unknown in JQL | Upgrade the install, then edit the issue or run **Scan open issues** so Precedent checks it again. |

</details>

<details>
<summary>Project layout</summary>

| Path | What is in it |
|---|---|
| `manifest.yml` | Forge modules, permissions and runtime |
| `src/engine/` | The matching engine and page readers: plain functions with no Forge calls |
| `src/services/` | Jira, Confluence and Teamwork Graph clients, and one file per feature |
| `src/workers/` | Queued scans and imports |
| `src/store/` | Forge storage |
| `src/contracts/` | Types and validation for stored data |
| `src/frontend/`, `src/resolvers.js` | The three screens: issue panel, Decision Ledger, Confluence byline |
| `src/actions.js`, `prompts/` | Rovo and MCP actions, and the agent's instructions |
| `src/triggers.js`, `src/index.js` | Event handlers, and the entry point for every function |
| `skills/precedent/SKILL.md` | Skill for coding agents |
| `bitbucket/` | The Bitbucket companion app |
| `automation/` | Jira Automation recipes |
| `test/`, `scripts/eval.mjs` | Tests, labelled examples and the quality report |

</details>

## License

[MIT](LICENSE)
