// "Fixed before?": when a bug is filed, find resolved bugs that look like the same bug, and say
// whether their fix held (reverted pull request, reopened, regression link).
//
// Compute as the app, show as the user: the trigger searches as the app and stores only issue
// keys and scores; everything a person sees (summaries, status, people, pull requests) is read
// again as that person when the panel opens, so nobody sees an issue they cannot open.

import { rankPastBugs } from '../engine/bugMatch.js';
import { DID_NOT_HOLD, fixOutcome } from '../engine/reverts.js';
import { extractDistinctiveBigrams, extractDistinctiveTerms } from '../engine/similarity.js';
import { extractSignatures, jqlPhrase, jqlString, jqlTerm } from '../engine/signatures.js';
import { claimOnce, getExpiring, getSettings, logActivity, setExpiring } from '../store/index.js';
import { DETAIL_FIELDS, addIssueComment, getIssue, getIssueChangelog, searchIssues, statusCategories, visibleIssues } from './atlassian.js';
import { deploymentSummary, developmentStatus, linkedPullRequests } from './graph.js';

const TTL_DAYS = 14;
const ENRICH_TIMEOUT_MS = 4000;

function hashText(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}

export const issueBugText = (issue) => `${issue.summary}\n${issue.description || ''}`;

/** Resolve after ms with `fallback` if the promise has not settled by then. */
export function withTimeout(promise, ms, fallback) {
  let timer;
  return Promise.race([promise, new Promise((resolve) => (timer = setTimeout(() => resolve(fallback), ms)))]).finally(() => clearTimeout(timer));
}

/**
 * The JQL for one past-fix search.
 * A: high precision, exact error signatures and phrases, Jira's own relevance order.
 * B: broad recall, the most distinctive words, resolved within the lookback window.
 * C: open bugs that already report the same thing.
 */
export function pastFixQueries(issue, { bugTypes = ['Bug'], lookbackDays = 730 } = {}) {
  const text = issueBugText(issue);
  const sigs = extractSignatures(text);
  const types = [...new Set([issue.issueType, ...bugTypes].filter(Boolean))];
  const typeClause = `issuetype in (${types.map(jqlString).join(', ')})`;
  const notSelf = issue.key ? ` AND key != ${jqlString(issue.key)}` : '';
  const exact = [...sigs.exceptions, ...sigs.codes, ...extractDistinctiveBigrams(issue.summary, { limit: 2 }).map((b) => b.phrase)]
    .slice(0, 5)
    .map(jqlPhrase)
    .filter(Boolean);
  const words = extractDistinctiveTerms(text, { limit: 4 }).map((t) => jqlTerm(t.word)).filter(Boolean);
  const queries = {};
  if (exact.length) queries.a = `${typeClause} AND statusCategory = Done${notSelf} AND (${exact.join(' OR ')})`;
  if (words.length) {
    queries.b = `${typeClause} AND statusCategory = Done AND resolved >= -${Number(lookbackDays) || 730}d${notSelf} AND (${words.join(' OR ')})`;
    queries.c = `${typeClause} AND statusCategory != Done${notSelf} AND (${words.join(' OR ')}) ORDER BY created ASC`;
  }
  return queries;
}

async function safeSearch(jql, max, asUser, fallbackJql) {
  if (!jql) return [];
  try {
    return await searchIssues(jql, max, { fields: DETAIL_FIELDS, asUser });
  } catch (e) {
    // a configured issue type this site does not have makes Jira reject the whole query (400):
    // search again with the bug's own type, which always exists
    if (e.status === 400 && fallbackJql && fallbackJql !== jql) return safeSearch(fallbackJql, max, asUser, null);
    console.warn('past-fix search failed', e.message);
    return [];
  }
}

/**
 * Search, score and rank. Returns keys and scores only.
 * @param {object} issue from getIssue(..., {fields: DETAIL_FIELDS})
 * @param {{asUser?: boolean, settings?: object, now?: number}} [opts]
 */
export async function computePastFixes(issue, { asUser = false, settings, now = Date.now() } = {}) {
  const s = settings || (await getSettings());
  const q = pastFixQueries(issue, { bugTypes: s.bugTypes, lookbackDays: s.pastFixLookbackDays });
  const own = issue.issueType ? pastFixQueries(issue, { bugTypes: [], lookbackDays: s.pastFixLookbackDays }) : {};
  const [a, b, c] = await Promise.all([safeSearch(q.a, 25, asUser, own.a), safeSearch(q.b, 50, asUser, own.b), safeSearch(q.c, 20, asUser, own.c)]);
  const pool = new Map();
  for (const i of [...a, ...b]) if (!pool.has(i.key) && pool.size < 50) pool.set(i.key, i);
  const matches = rankPastBugs(issue, [...pool.values()], { limit: 3, now, lookbackDays: s.pastFixLookbackDays });
  // an open report of the same bug that came first
  const open = rankPastBugs(issue, c.filter((x) => !issue.created || !x.created || x.created <= issue.created), { limit: 1, now, lookbackDays: 3650 });
  const openDuplicate = open[0]?.likely ? open[0] : null;
  return { matches, openDuplicate, candidates: pool.size };
}

/**
 * Find past fixes for an issue as the app and store keys and scores (14 days).
 * @returns {Promise<{textHash: string, checkedAt: string, matches: object[], openDuplicate: object|null}>}
 */
export async function findPastFixes(issue, { settings } = {}) {
  const res = await computePastFixes(issue, { settings });
  const record = {
    textHash: hashText(issueBugText(issue)),
    checkedAt: new Date().toISOString(),
    project: issue.project,
    matches: res.matches,
    openDuplicate: res.openDuplicate,
  };
  await setExpiring(`fixes:${issue.key}`, record, TTL_DAYS);
  if (res.matches.some((m) => m.likely)) {
    await logActivity({ type: 'past-fix-found', target: issue.key, title: issue.summary, matches: res.matches.filter((m) => m.likely).map((m) => m.key) });
  }
  return record;
}

/** The stored record if it still describes this issue's text, else a fresh one. */
export async function storedOrFreshPastFixes(issue, { settings, force = false } = {}) {
  const stored = force ? null : await getExpiring(`fixes:${issue.key}`);
  if (stored && stored.textHash === hashText(issueBugText(issue))) return stored;
  return findPastFixes(issue, { settings });
}

/** What happened after a past bug was fixed, from its status history, links and pull requests. */
async function outcomeFor(past, { cloudId, asUser, categories }) {
  const graphOk = asUser && cloudId;
  const [changelog, prs, dev] = await Promise.allSettled([
    getIssueChangelog(past.key, { asUser }),
    // Teamwork Graph runs only as a user; it can fail with "not permitted" inside Rovo actions
    graphOk ? linkedPullRequests(cloudId, past.id) : Promise.resolve({ items: [] }),
    graphOk ? developmentStatus(cloudId, past.id) : Promise.resolve({ deployments: [] }),
  ]);
  const transitions = changelog.status === 'fulfilled' ? changelog.value : [];
  const prItems = prs.status === 'fulfilled' ? prs.value.items || [] : [];
  const deployments = dev.status === 'fulfilled' ? dev.value.deployments || [] : [];
  const outcome = fixOutcome({ prs: prItems, transitions, categories, links: past.links || [], deployments });
  return {
    ...outcome,
    prs: prItems.slice(0, 5),
    deployment: deploymentSummary(deployments),
    prsUnavailable: prs.status === 'fulfilled' ? prs.value.unavailable || null : 'Teamwork Graph request failed',
  };
}

/**
 * The "Fixed before?" section for an issue, as the viewer sees it. Inaccessible past bugs are
 * dropped; each kept one gets its fix outcome (status history, links and pull requests, read
 * within a 4-second budget: what does not arrive in time is shown as unknown).
 */
export async function pastFixesView(issueKey, { cloudId, force = false, asUser = true } = {}) {
  const settings = await getSettings();
  const issue = await getIssue(issueKey, { fields: DETAIL_FIELDS, asUser });
  const record = await storedOrFreshPastFixes(issue, { settings, force });
  const keys = [...record.matches.map((m) => m.key), ...(record.openDuplicate ? [record.openDuplicate.key] : [])];
  const visible = new Map((await visibleIssues(keys, { asUser })).map((i) => [i.key, i]));
  const categories = await statusCategories();
  const matches = await Promise.all(
    record.matches
      .filter((m) => visible.has(m.key))
      .map(async (m) => {
        const past = visible.get(m.key);
        const outcome = await withTimeout(outcomeFor(past, { cloudId, asUser, categories }), ENRICH_TIMEOUT_MS, { state: 'unknown', label: 'Could not check in time', evidence: [], revertPrs: [], prs: [] });
        return {
          key: past.key,
          summary: past.summary,
          url: past.url,
          status: past.status,
          resolution: past.resolution || null,
          resolved: past.resolved || null,
          fixedBy: past.assignee?.name || null,
          sameProject: past.project === issue.project,
          score: m.score,
          likely: m.likely,
          reasons: m.reasons,
          outcome,
        };
      })
  );
  // remember only each outcome's state (no content), so the status lozenge can say "Fix was reverted"
  const outcomes = Object.fromEntries(matches.map((m) => [m.key, m.outcome.state]));
  if (JSON.stringify(outcomes) !== JSON.stringify(record.outcomes || {})) {
    const { expiresAt: _drop, ...rest } = record;
    await setExpiring(`fixes:${issue.key}`, { ...rest, outcomes: { ...(record.outcomes || {}), ...outcomes } }, TTL_DAYS);
  }
  const dup = record.openDuplicate && visible.get(record.openDuplicate.key);
  return {
    issueKey: issue.key,
    isBug: (settings.bugTypes || []).includes(issue.issueType),
    checkedAt: record.checkedAt,
    matches,
    openDuplicate: dup ? { key: dup.key, summary: dup.summary, url: dup.url, status: dup.status, score: record.openDuplicate.score, reasons: record.openDuplicate.reasons } : null,
    // nothing about matches the viewer cannot open is returned, not even how many there were
  };
}

/**
 * Trigger path: a bug was created. Find past fixes; if a same-project fix for the likely same
 * bug was reopened or reverted and the admin turned the comment on, say so once on the new bug.
 * Cross-project matches never get a comment: they stay in the panel, for people who can see them.
 */
export async function onBugCreated(issue, { settings } = {}) {
  const s = settings || (await getSettings());
  if (!(s.bugTypes || []).includes(issue.issueType)) return null;
  const record = await findPastFixes(issue, { settings: s });
  if (!s.revertComment) return record;
  const top = record.matches.find((m) => m.likely);
  if (!top) return record;
  const [past] = await visibleIssues([top.key], { asUser: false });
  if (!past || past.project !== issue.project) return record;
  const categories = await statusCategories();
  const outcome = await outcomeFor(past, { asUser: false, categories });
  if (!DID_NOT_HOLD.has(outcome.state)) return record;
  if (!(await claimOnce(`revert:${issue.id || issue.key}:${past.key}`))) return record;
  await addIssueComment(issue.key, revertCommentAdf(past, outcome)).catch((e) => console.warn(`could not comment on ${issue.key}`, e.message));
  return record;
}

function revertCommentAdf(past, outcome) {
  const txt = (text, marks) => (marks ? { type: 'text', text, marks } : { type: 'text', text });
  return {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'panel',
        attrs: { panelType: 'note' },
        content: [
          { type: 'paragraph', content: [txt('Precedent: this looks like a bug that was fixed before', [{ type: 'strong' }])] },
          {
            type: 'paragraph',
            content: [
              txt(`${past.key}: ${past.summary} `),
              ...(past.url ? [txt('(open)', [{ type: 'link', attrs: { href: past.url } }])] : []),
              txt(`. ${outcome.label}${outcome.evidence.length ? `: ${outcome.evidence.join('; ')}` : ''}.`),
            ],
          },
          { type: 'paragraph', content: [txt('Read how it was fixed, and why that did not hold, before fixing it again. The Precedent panel on this issue has the details.')] },
        ],
      },
    ],
  };
}

/**
 * Past fixes for free text (Rovo, MCP), searched directly as the user so only what they can see
 * comes back. Nothing is stored.
 */
export async function pastFixesForText(text, { cloudId } = {}) {
  const settings = await getSettings();
  const [summary, ...rest] = String(text).split(/\n|(?<=[.!?])\s/);
  const issue = { summary: summary || String(text), description: rest.join(' '), issueType: (settings.bugTypes || ['Bug'])[0] };
  const res = await computePastFixes(issue, { asUser: true, settings });
  const visible = new Map((await visibleIssues(res.matches.map((m) => m.key), { asUser: true })).map((i) => [i.key, i]));
  const categories = await statusCategories();
  const matches = await Promise.all(
    res.matches
      .filter((m) => visible.has(m.key))
      .map(async (m) => {
        const past = visible.get(m.key);
        const outcome = await withTimeout(outcomeFor(past, { cloudId, asUser: true, categories }), ENRICH_TIMEOUT_MS, { state: 'unknown', label: 'Could not check in time', evidence: [], revertPrs: [], prs: [] });
        return { key: past.key, summary: past.summary, url: past.url, resolved: past.resolved || null, fixedBy: past.assignee?.name || null, score: m.score, likely: m.likely, reasons: m.reasons, outcome };
      })
  );
  return { matches, openDuplicate: null };
}
