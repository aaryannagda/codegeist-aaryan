// "Related work": when an epic is created or renamed, or a plan / RFC / proposal page is
// published, find open work elsewhere (other Jira projects, other Confluence spaces) that is
// about the same thing, and who owns it.
//
// Same privacy rule as "Fixed before?": the trigger searches as the app and stores only ids and
// scores; titles, owners, teams, progress and pull requests are read again as the viewer when
// the panel or byline opens, so nobody learns about work they cannot open.

import { rankRelated, relatedSearchTerms } from '../engine/overlap.js';
import { cqlString, jqlString, sanitizeForJql } from '../engine/signatures.js';
import { getExpiring, getSettings, listExpiring, logActivity, setExpiring, setFlag } from '../store/index.js';
import {
  DETAIL_FIELDS,
  addIssueComment,
  getIssue,
  getPage,
  linkIssuesAsUser,
  projectLead,
  searchConfluence,
  searchIssues,
  teamFieldId,
  visibleIssues,
} from './atlassian.js';
import { deploymentSummary, developmentStatus, linkedPullRequests, pagePeople, spaceTeams, workItemGoals } from './graph.js';
import { withTimeout } from './pastFixes.js';

const TTL_DAYS = 7;
const ENRICH_TIMEOUT_MS = 4000;

function hashText(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}

const itemText = (item) => `${item.title}\n${item.text || ''}`;
const storeKey = (kind, id) => `overlap:${kind}:${id}`;

// ---------------------------------------------------------------- queries

/** A text clause per search term: pairs need both words, single words just themselves. */
function textClauses(field, item, quote) {
  const { pairs, words } = relatedSearchTerms(item);
  const clause = (w) => {
    const clean = sanitizeForJql(w);
    return clean ? `${field} ~ ${quote(clean)}` : null;
  };
  const out = [
    ...pairs.map((p) => {
      const parts = p.split(' ').map(clause).filter(Boolean);
      return parts.length > 1 ? `(${parts.join(' AND ')})` : parts[0];
    }),
    ...words.map(clause),
  ].filter(Boolean);
  return out.length ? `(${out.join(' OR ')})` : null;
}

/**
 * The searches for one item. Jira: open work in *other* projects updated in the lookback window.
 * Confluence: recently edited pages, leaving out the item's own space (for a page) and the
 * spaces the admin excluded. A Jira project key is never assumed to be a Confluence space key.
 */
export function relatedQueries(item, { lookbackDays = 90, excludedSpaces = [] } = {}) {
  const days = Number(lookbackDays) || 90;
  const jqlText = textClauses('text', item, jqlString);
  const cqlText = textClauses('text', item, cqlString);
  const jira = jqlText
    ? [
        item.projectKey ? `project != ${jqlString(item.projectKey)}` : null,
        item.key ? `key != ${jqlString(item.key)}` : null,
        'statusCategory != Done',
        `updated >= -${days}d`,
        jqlText,
      ]
        .filter(Boolean)
        .join(' AND ')
    : null;
  const spaces = [...new Set((excludedSpaces || []).filter(Boolean))];
  const confluence = cqlText
    ? [
        'type = page',
        `lastmodified >= now(${cqlString(`-${days}d`)})`,
        item.pageId ? `id != ${Number(item.pageId)}` : null,
        // a page's own space is about the same work by definition: look elsewhere
        item.spaceId ? `space.id != ${Number(item.spaceId)}` : null,
        spaces.length ? `space not in (${spaces.map(cqlString).join(', ')})` : null,
        cqlText,
      ]
        .filter(Boolean)
        .join(' AND ')
    : null;
  return { jira, confluence };
}

async function dismissedFor(id) {
  const rows = await listExpiring(`dismiss:${id}:`, 500).catch(() => []);
  return new Set(rows.map((r) => r.key.split(':').slice(2).join(':')));
}

/**
 * Search and rank, ids and scores only.
 * @param {{kind: 'issue'|'page', key?: string, pageId?: string, projectKey?: string, spaceId?: string, title: string, text?: string}} item
 */
export async function computeRelated(item, { asUser = false, settings, limit = 3 } = {}) {
  const s = settings || (await getSettings());
  const q = relatedQueries(item, { lookbackDays: s.relatedLookbackDays, excludedSpaces: s.excludedSpaces });
  const [issues, pages, dismissed] = await Promise.all([
    q.jira
      ? searchIssues(q.jira, 50, { fields: 'summary,description,issuetype,project,status', asUser }).catch((e) => {
          console.warn('related Jira search failed', e.message);
          return [];
        })
      : [],
    q.confluence
      ? searchConfluence(q.confluence, { max: 25, asUser }).catch((e) => {
          // Confluence is optional for the app: without it, related work is Jira-only
          console.warn('related Confluence search failed', e.message);
          return [];
        })
      : [],
    dismissedFor(item.key || item.pageId),
  ]);
  const candidates = [
    ...issues.map((i) => ({ kind: 'issue', id: i.id, key: i.key, title: i.summary, text: i.description })),
    ...pages.map((p) => ({ kind: 'page', id: p.id, title: p.title, text: p.excerpt })),
  ];
  return rankRelated(item, candidates, { limit, dismissed });
}

async function store(kind, id, item, matches) {
  const record = { textHash: hashText(itemText(item)), checkedAt: new Date().toISOString(), matches };
  await setExpiring(storeKey(kind, id), record, TTL_DAYS);
  if (matches.length) await logActivity({ type: 'related-work-found', target: kind === 'issue' ? id : `page:${id}`, title: item.title, matches: matches.map((m) => m.key || `page:${m.id}`) });
  return record;
}

export function issueItem(issue) {
  return { kind: 'issue', key: issue.key, projectKey: issue.project, title: issue.summary, text: issue.description };
}

export function pageItem(page) {
  return { kind: 'page', pageId: String(page.id), spaceId: page.spaceId ? String(page.spaceId) : '', title: page.title, text: String(page.text || '').slice(0, 4000) };
}

/** Trigger path for an epic (or another configured type). */
export async function findRelatedForIssue(issue, { settings } = {}) {
  const item = issueItem(issue);
  return store('issue', issue.key, item, await computeRelated(item, { settings }));
}

/** Trigger path for a plan, RFC or proposal page. */
export async function findRelatedForPage(page, { settings } = {}) {
  const item = pageItem(page);
  return store('page', String(page.id), item, await computeRelated(item, { settings }));
}

async function storedOrFresh(kind, id, item, { settings, force }) {
  const stored = force ? null : await getExpiring(storeKey(kind, id));
  if (stored && stored.textHash === hashText(itemText(item))) return stored;
  return store(kind, id, item, await computeRelated(item, { settings }));
}

// ---------------------------------------------------------------- what the viewer sees

/** Done / total child issues of an epic, as the viewer. */
async function childProgress(key) {
  const children = await searchIssues(`parent = ${jqlString(key)}`, 100, { fields: 'status', asUser: true });
  return { done: children.filter((c) => c.statusCategory === 'done').length, total: children.length };
}

async function enrichIssue(issue, { cloudId }) {
  const none = Promise.resolve(null);
  const [lead, progress, prs, teams, goals, dev] = await Promise.allSettled([
    issue.assignee || issue.reporter ? none : projectLead(issue.project),
    /epic|initiative/i.test(issue.issueType) ? childProgress(issue.key) : none,
    cloudId ? linkedPullRequests(cloudId, issue.id) : Promise.resolve({ items: [] }),
    // Teamwork Graph context: the project's Atlassian team, the goals the work serves, and where it shipped
    cloudId && !issue.team && issue.projectId ? spaceTeams(cloudId, 'jira', issue.projectId) : none,
    cloudId ? workItemGoals(cloudId, issue.id) : none,
    cloudId ? developmentStatus(cloudId, issue.id) : none,
  ]);
  const value = (r) => (r.status === 'fulfilled' ? r.value : null);
  const owner = issue.assignee || issue.reporter || value(lead);
  const team = issue.team || value(teams)?.items?.[0]?.name || issue.projectName || issue.project;
  return {
    owner: owner ? { accountId: owner.accountId, name: owner.name, role: issue.assignee ? 'assignee' : issue.reporter ? 'reporter' : 'project lead' } : null,
    team,
    progress: value(progress),
    pullRequests: prs.status === 'fulfilled' ? (prs.value.items || []).length : null,
    goals: (value(goals)?.items || []).map((g) => ({ name: g.name, key: g.key, url: g.url, state: g.state, atRisk: g.atRisk })),
    deployment: deploymentSummary(value(dev)?.deployments || []),
  };
}

/**
 * The "Related work" section as the viewer sees it. Matches the viewer cannot open are dropped,
 * and nothing about them (not even a count) is returned.
 * @param {'issue'|'page'} kind
 * @param {string} id issue key or page id
 */
export async function relatedWorkView(kind, id, { cloudId, force = false } = {}) {
  const settings = await getSettings();
  let item;
  if (kind === 'issue') {
    item = issueItem(await getIssue(id, { asUser: true, fields: DETAIL_FIELDS }));
  } else {
    item = pageItem(await getPage(id, { asUser: true }));
  }
  const record = await storedOrFresh(kind, id, item, { settings, force });
  const issueKeys = record.matches.filter((m) => m.kind === 'issue').map((m) => m.key);
  const pageIds = record.matches.filter((m) => m.kind === 'page').map((m) => m.id);
  const teamField = await teamFieldId().catch(() => null);
  const fields = `${DETAIL_FIELDS}${teamField ? `,${teamField}` : ''}`;
  const [issues, pages] = await Promise.all([
    visibleIssues(issueKeys, { asUser: true, fields }),
    pageIds.length ? searchConfluence(`id in (${pageIds.map((p) => Number(p)).filter(Boolean).join(',')})`, { max: pageIds.length, asUser: true }).catch(() => []) : [],
  ]);
  const issueBy = new Map(issues.map((i) => [i.key, i]));
  const pageBy = new Map(pages.map((p) => [p.id, p]));
  const empty = { owner: null, team: null, progress: null, pullRequests: null, goals: [], deployment: null };
  const matches = await Promise.all(
    record.matches.map(async (m) => {
      if (m.kind === 'issue') {
        const i = issueBy.get(m.key);
        if (!i) return null;
        const extra = await withTimeout(enrichIssue(i, { cloudId }), ENRICH_TIMEOUT_MS, empty);
        return { kind: 'issue', id: i.id, key: i.key, title: i.summary, url: i.url, type: i.issueType, status: i.status, project: i.project, score: m.score, reasons: m.reasons, ...extra };
      }
      const p = pageBy.get(m.id);
      if (!p) return null;
      const [people, teams] = await Promise.all([
        withTimeout(pagePeople(cloudId, p.id), ENRICH_TIMEOUT_MS, { owners: [] }),
        cloudId && p.spaceId ? withTimeout(spaceTeams(cloudId, 'confluence', p.spaceId), ENRICH_TIMEOUT_MS, { items: [] }) : { items: [] },
      ]);
      const owner = people.owners?.[0] || null;
      return {
        kind: 'page',
        id: p.id,
        title: p.title,
        url: p.url,
        team: teams.items?.[0]?.name || p.spaceName || p.spaceKey,
        score: m.score,
        reasons: m.reasons,
        owner: owner ? { accountId: owner.accountId, name: owner.name, role: 'page owner' } : null,
      };
    })
  );
  return { kind, id, checkedAt: record.checkedAt, matches: matches.filter(Boolean) };
}

/** Related work for free text (Rovo, MCP): searched as the user, nothing stored. */
export async function relatedWorkForText(text, { cloudId } = {}) {
  const [title, ...rest] = String(text).split(/\n|(?<=[.!?])\s/);
  const item = { kind: 'issue', title: title || String(text), text: rest.join(' ') };
  const ranked = await computeRelated(item, { asUser: true });
  const pageIds = ranked.filter((m) => m.kind === 'page').map((m) => Number(m.id)).filter(Boolean);
  const [issues, pages] = await Promise.all([
    visibleIssues(ranked.filter((m) => m.kind === 'issue').map((m) => m.key), { asUser: true }),
    pageIds.length ? searchConfluence(`id in (${pageIds.join(',')})`, { max: pageIds.length, asUser: true }).catch(() => []) : [],
  ]);
  const by = new Map(issues.map((i) => [i.key, i]));
  const pageBy = new Map(pages.map((p) => [p.id, p]));
  const out = [];
  for (const m of ranked) {
    if (m.kind === 'issue') {
      const i = by.get(m.key);
      if (!i) continue;
      const extra = await withTimeout(enrichIssue(i, { cloudId }), ENRICH_TIMEOUT_MS, {});
      out.push({ kind: 'issue', key: i.key, title: i.summary, url: i.url, status: i.status, project: i.project, score: m.score, reasons: m.reasons, ...extra });
    } else {
      const p = pageBy.get(m.id);
      if (p) out.push({ kind: 'page', id: p.id, title: p.title, url: p.url, team: p.spaceName || p.spaceKey, score: m.score, reasons: m.reasons });
    }
  }
  return { matches: out };
}

// ---------------------------------------------------------------- actions (on click, as the user)

/** "Not related": never show this pair again, from either side. */
export async function dismissRelated(kind, id, otherId) {
  await Promise.all([setFlag(`dismiss:${id}:${otherId}`), setFlag(`dismiss:${otherId}:${id}`)]);
  const stored = await getExpiring(storeKey(kind, id));
  if (stored) {
    const { expiresAt: _drop, ...rest } = stored;
    await setExpiring(storeKey(kind, id), { ...rest, matches: rest.matches.filter((m) => (m.key || m.id) !== otherId) }, TTL_DAYS);
  }
  return { ok: true };
}

export async function linkRelated(issueKey, otherKey) {
  await linkIssuesAsUser(issueKey, otherKey, 'Relates');
  return { ok: true };
}

/** Comment on the current issue, mentioning the other work's owner. Only ever on a click. */
export async function mentionOwner(issueKey, { accountId, name, title, url }) {
  const txt = (text, marks) => (marks ? { type: 'text', text, marks } : { type: 'text', text });
  const body = {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'mention', attrs: { id: accountId, text: `@${name || 'owner'}` } },
          txt(' this looks related to '),
          url ? txt(title || url, [{ type: 'link', attrs: { href: url } }]) : txt(title || 'your work'),
          txt('. Worth comparing notes before both go ahead?'),
        ],
      },
    ],
  };
  await addIssueComment(issueKey, body, { asUser: true });
  return { ok: true };
}
