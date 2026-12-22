// What the person asking may see. Precedent checks issues and pages as the app, so it knows about
// work in projects some people cannot open. Before any of it is shown to a person or an agent
// (the ledger's conflict list and activity, a decision's details, list-conflicts), the titles and
// texts are filtered to what that person can open in Jira and Confluence themselves.

import { searchConfluence, visibleIssues } from './atlassian.js';

const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

async function inBatches(ids, size, fetchSome) {
  const parts = [];
  for (let i = 0; i < ids.length; i += size) parts.push(ids.slice(i, i + size));
  const seen = new Set();
  for (const found of await Promise.all(parts.map(fetchSome))) found.forEach((id) => seen.add(id));
  return seen;
}

// signed out of a product, or no licence for it: nothing there is visible. Anything else (a rate
// limit, an outage) is an error, so an empty list is never mistaken for "no conflicts".
const none = (e) => {
  if ([401, 403, 404].includes(e.status)) return [];
  throw e;
};

/**
 * The checked items among these that the current user can open.
 * @param {{kind: 'issue'|'page', id: string}[]} items
 * @returns {Promise<Set<string>>} "issue:KEY" and "page:123" for the visible ones
 */
export async function visibleItems(items) {
  const keys = [...new Set(items.filter((x) => x.kind === 'issue' && ISSUE_KEY.test(x.id)).map((x) => x.id))];
  const pages = [...new Set(items.filter((x) => x.kind === 'page').map((x) => String(Number(x.id) || '')).filter(Boolean))];
  const [i, p] = await Promise.all([
    inBatches(keys, 50, async (some) => (await visibleIssues(some, { asUser: true, fields: 'summary' }).catch(none)).map((x) => `issue:${x.key}`)),
    inBatches(pages, 25, async (some) => (await searchConfluence(`id in (${some.join(',')})`, { max: some.length, asUser: true }).catch(none)).map((x) => `page:${x.id}`)),
  ]);
  return new Set([...i, ...p]);
}

export async function canSee(kind, id) {
  return (await visibleItems([{ kind, id: String(id || '') }])).size > 0;
}

/** The item an activity entry names, if it names one. */
export function activityItem(entry) {
  const target = String(entry?.target || '');
  if (target.startsWith('page:')) return { kind: 'page', id: target.slice(5) };
  return ISSUE_KEY.test(target) ? { kind: 'issue', id: target } : null;
}
