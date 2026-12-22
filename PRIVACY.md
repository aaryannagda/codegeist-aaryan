# Precedent: Privacy Policy

_Effective 22 December 2026_

Precedent is an Atlassian Forge app built by Aaryan Nagda, an independent developer, for Atlassian Codegeist 2026. This policy explains what data the app reads, what it stores, and where.

## Where your data lives

Precedent runs entirely on Atlassian's Forge platform. It has no servers of its own and makes no calls outside Atlassian. Everything it stores is kept in Forge hosted storage that belongs to your installation, under the data residency of your Jira site. The developer has no access to that stored data. App error logs record only identifiers such as issue keys and page IDs, never issue or page content.

## What the app reads

- **Jira issues**: summary, description, labels, components and status, to check new or edited work against your recorded decisions.
- **Confluence pages**: title, body and labels, to import decisions (ADR pages, the Decision template, `/decision` items) and to check design documents against existing decisions.
- **Teamwork Graph**: pull requests, builds and deployments linked to an issue; the Atlassian teams linked to a project or space; the goals an issue contributes to and their latest status; and the owners and contributors of a decision's source page. These are shown in the app and are not stored.
- **Pull requests** (only if you install the Precedent for Bitbucket companion app and connect it): the title, description and dependency manifest changes of each pull request, sent by the companion app to Precedent's web trigger with a key your admin creates. They are checked and not stored; the activity log keeps the pull request's title and link.

## What the app stores

- **Decision records**: title, chosen and rejected options, reasons, rationale, tags, status, dates, and a link to where the decision came from.
- **Check results**: for each checked issue or page, which decisions it relates to, the verdict, a short text snippet as evidence, and the item's title and link.
- **Exceptions and proposals**: the note entered when work is marked as an intentional exception, and proposed decisions.
- **Atlassian account IDs**: of the users who record decisions or mark exceptions, so the ledger can show who did what. Names and emails are not stored.
- **Activity log**: recent events such as "conflict found" and "decision recorded", deleted automatically after 30 days.
- **Settings**: the app's configuration for your site.
- **AI second opinions** (only if an admin turns them on): the model's verdict and the two short quotes it gave, kept for 30 days so the same text is never sent twice, plus a monthly count of questions and tokens.
- **Pull request check key**: a SHA-256 hash of the key, in Forge's encrypted secret storage. The key itself is never stored.

## What the app does in your products

When it finds a new conflict, Precedent adds one comment to the Jira issue, and later edits that same comment when the conflict is resolved. You can turn this off in the Decision Ledger settings.

Precedent also writes a `precedent` property on each checked issue (its verdict and the ids of the decisions involved, never other content), so JQL and Jira Automation can use it. You can turn this off in the settings.

If an admin sets up review reminders, Precedent creates one Jira task per decision that is due for review, in the project the admin chose.

If an admin connects the Teamwork Graph connector, Precedent writes each decision (the same fields as the ledger) into your organisation's Teamwork Graph, readable by everyone on the site, so Rovo Search can find it. Disconnecting removes them.

## Who can see what

Decisions are visible to everyone who can open the Decision Ledger on your site, including decisions imported from Confluence pages. Issues and pages are not: Precedent checks them as an app, and before it shows a title, a quote or a match to a person or an agent, it confirms with Jira or Confluence that this person can open it. The titles of pull requests checked through the companion app appear in the ledger's activity feed, to everyone who can open the ledger.

## What the app does not do

- It does not sell or share data with anyone.
- It does not use analytics, tracking or advertising.
- It does not send data to third-party AI services. The Rovo agent runs inside Atlassian. The optional AI second opinion (off by default) uses Atlassian-hosted models through Forge LLMs: when an admin turns it on, the text of a work item and of one recorded decision are sent to that Atlassian service for an answer, under Atlassian's terms for Forge LLMs.

## Retention and deletion

Admins can delete any decision from the Decision Ledger. When the app is uninstalled, Atlassian deletes its stored data according to the Forge hosted storage data lifecycle.

## Contact

Questions or requests: open an issue at https://github.com/aaryannagda/codegeist-aaryan/issues
