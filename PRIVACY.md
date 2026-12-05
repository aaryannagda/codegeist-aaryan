# Precedent: Privacy Policy

_Effective 6 December 2026_

Precedent is an Atlassian Forge app built by Aaryan Nagda, an independent developer, for Atlassian Codegeist 2026. This policy explains what data the app reads, what it stores, and where.

## Where your data lives

Precedent runs entirely on Atlassian's Forge platform. It has no servers of its own and makes no calls outside Atlassian. Everything it stores is kept in Forge hosted storage that belongs to your installation, under the data residency of your Jira site. The developer has no access to that stored data. App error logs record only identifiers such as issue keys and page IDs, never issue or page content.

## What the app reads

- **Jira issues**: summary, description, labels, components and status, to check new or edited work against your recorded decisions.
- **Confluence pages**: title, body and labels, to import decisions (ADR pages, the Decision template, `/decision` items) and to check design documents against existing decisions.
- **Teamwork Graph**: pull requests linked to an issue, and the owners and contributors of a decision's source page. These are shown in the app and are not stored.

## What the app stores

- **Decision records**: title, chosen and rejected options, reasons, rationale, tags, status, dates, and a link to where the decision came from.
- **Check results**: for each checked issue or page, which decisions it relates to, the verdict, a short text snippet as evidence, and the item's title and link.
- **Exceptions and proposals**: the note entered when work is marked as an intentional exception, and proposed decisions.
- **Atlassian account IDs**: of the users who record decisions or mark exceptions, so the ledger can show who did what. Names and emails are not stored.
- **Activity log**: recent events such as "conflict found" and "decision recorded", deleted automatically after 30 days.
- **Settings**: the app's configuration for your site.

## What the app does in your products

When it finds a new conflict, Precedent adds one comment to the Jira issue. You can turn this off in the Decision Ledger settings.

## What the app does not do

- It does not sell or share data with anyone.
- It does not use analytics, tracking or advertising.
- It does not send data to third-party AI services. The Rovo agent runs inside Atlassian.

## Retention and deletion

Admins can delete any decision from the Decision Ledger. When the app is uninstalled, Atlassian deletes its stored data according to the Forge hosted storage data lifecycle.

## Contact

Questions or requests: open an issue at https://github.com/aaryannagda/codegeist-aaryan/issues
