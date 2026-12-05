# Precedent: demo video script (target 4:30)

Setup before recording: sample decisions loaded; one Confluence ADR page ("ADR-012: Feature flag provider") with label `adr`; Rovo chat open in a second tab; Claude Code connected to the MCP endpoint in a terminal.

| Time | Screen | Say |
|---|---|---|
| 0:00 | Title card | "Teams make decisions, then forget them. Six months later someone re-opens a decision nobody remembers making. And now AI coding agents do it at machine speed." |
| 0:20 | Decision Ledger, Decisions tab | "Precedent keeps your team's decisions: what you chose, what you rejected, and why. They come from Confluence ADRs, the decision template, /decision items in meeting notes, or Rovo." |
| 0:45 | Confluence: edit ADR-012 page, publish; byline shows Precedent | "Publish an ADR and it's in the ledger. No copy-paste." |
| 1:05 | Jira: create "Migrate customer login to Firebase Auth" | "Now the moment that matters: someone proposes work." |
| 1:20 | Issue: panel lozenge "1 conflict", comment appears | "Precedent checked it as it was created. DEC-1 rejected Firebase Auth because on-prem customers couldn't log in. Here's the source, and here's who to ask: the page owners, from Teamwork Graph. It even sees the PR already linked to this issue." |
| 1:55 | Click "Propose a change", submit | "Decisions aren't laws. If things changed, propose a new decision. It goes to the ledger as proposed." |
| 2:15 | Ledger: open proposal, Accept; old decision shows Superseded | "Accept it and the old decision is superseded, with the history kept." |
| 2:35 | Create "Expose shipment tracking to partners over GraphQL" | "This one conflicts too, but that decision is past its review date, so Precedent suggests revisiting it rather than working around it." |
| 2:55 | Rovo chat, Precedent agent | "Ask Rovo: why don't we use GraphQL for partners? Record a decision in one sentence." |
| 3:25 | Terminal: Claude Code task "add Mixpanel to the driver app" | "And the part I'm proudest of: coding agents. Claude Code calls Precedent over MCP before it writes code, sees DEC-4 banned third-party analytics SDKs, and stops to ask." |
| 4:00 | Ledger Conflicts tab + Scan open issues | "One click checks the whole backlog. Every finding is explainable: the option, the cue, the original reason." |
| 4:15 | Closing card | "Precedent. Your team already decided; now the work knows. Built on Forge with Rovo agents, MCP and Teamwork Graph." |

Bonus-prize notes to state in the Devpost write-up:
- Rovo: `rovo:agent` with 7 reusable `action` modules (GET/CREATE/UPDATE), usable by any Rovo Studio agent.
- MCP: `rovo:mcp` exposes 5 tools; `skills/precedent/SKILL.md` is the open-source skill for third-party agents.
- Teamwork Graph: curated queries for linked pull requests and page owners/contributors.
