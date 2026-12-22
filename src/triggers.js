// Product event triggers and the issue-context status lozenge.

import { getCheck, getExpiring, getSettings, ledgerMeta, listDecisions } from './store/index.js';
import { checkIssue, checkPage, openConflicts } from './services/checker.js';
import { DETAIL_FIELDS, getIssue, getPage, visibleIssues } from './services/atlassian.js';
import { importLabelledPages, ingestPage } from './services/ingest.js';
import { onBugCreated } from './services/pastFixes.js';
import { findRelatedForIssue, findRelatedForPage } from './services/relatedWork.js';
import { DID_NOT_HOLD } from './engine/reverts.js';
import { syncAllDecisions } from './services/graphConnector.js';
import { runReviewReminders } from './services/reminders.js';

// what can change a verdict, and the status: closing an issue closes its conflicts
const RELEVANT_FIELDS = new Set(['summary', 'description', 'labels', 'component', 'components', 'status']);
const TEXT_FIELDS = new Set(['summary', 'description']);

/** Is there any decision at all? (cheap: the ledger version exists once anything was saved) */
async function hasDecisions() {
  return Boolean(await ledgerMeta()) || (await listDecisions()).length > 0;
}

export async function onIssueEvent(event) {
  const key = event?.issue?.key;
  if (!key) return;
  const created = event.eventType === 'avi:jira:created:issue';
  const changed = (event.changelog?.items || []).map((i) => String(i.field || i.fieldId || '').toLowerCase());
  if (!created && changed.length && !changed.some((f) => RELEVANT_FIELDS.has(f))) return;
  const textChanged = created || !changed.length || changed.some((f) => TEXT_FIELDS.has(f));

  let issue;
  try {
    issue = await getIssue(key, { fields: DETAIL_FIELDS });
  } catch (e) {
    console.error(`read ${key} failed`, e.message);
    return;
  }
  const settings = await getSettings();
  const jobs = [];
  if (await hasDecisions()) jobs.push(['decisions', () => checkIssue(key, { issue, comment: true, actor: event.atlassianId || null })]);
  // Fixed before? runs when a bug is filed
  if (created && (settings.bugTypes || []).includes(issue.issueType)) jobs.push(['past fixes', () => onBugCreated(issue, { settings })]);
  // Related work runs on new and renamed epics (and the other configured types)
  if (textChanged && (settings.relatedTypes || []).includes(issue.issueType)) {
    jobs.push(['related work', () => findRelatedForIssue(issue, { settings })]);
  }
  const results = await Promise.allSettled(jobs.map(([, run]) => run()));
  results.forEach((r, i) => r.status === 'rejected' && console.error(`${jobs[i][0]} for ${key} failed`, r.reason?.message || r.reason));
}

export async function onPageEvent(event) {
  const content = event?.content;
  if (!content?.id || (content.type && content.type !== 'page') || event.selfGenerated) return;
  const settings = await getSettings();
  try {
    const page = await getPage(content.id);
    await ingestPage(page.id, { page });
    if (settings.checkPages && (await hasDecisions())) await checkPage(page.id, { page });
    // plans, RFCs and proposals are checked for overlapping work elsewhere
    const watched = new Set((settings.relatedPageLabels || []).map((l) => l.toLowerCase()));
    if (page.labels.some((l) => watched.has(l.toLowerCase()))) await findRelatedForPage(page, { settings });
  } catch (e) {
    console.error(`page ${content.id} failed`, e.message);
  }
}

/**
 * Daily job: re-import labelled decision pages (missed page events), open review tasks for
 * decisions coming up for review, and re-send to the Teamwork Graph anything a live push missed.
 */
export async function dailySync() {
  const settings = await getSettings();
  try {
    const res = await importLabelledPages(settings.scanLabels);
    console.log(`daily sync: ${res.pagesScanned} pages, ${res.created} new, ${res.updated} updated`);
  } catch (e) {
    console.warn('daily sync skipped', e.message);
  }
  try {
    const r = await runReviewReminders({ settings });
    if (r.created.length || r.failed) console.log(`review reminders: ${r.created.length} tasks opened, ${r.failed} failed`);
  } catch (e) {
    console.warn('review reminders skipped', e.message);
  }
  try {
    const g = await syncAllDecisions();
    if (!g.skipped) console.log(`teamwork graph: ${g.sent} decisions sent, ${g.rejected} rejected`);
  } catch (e) {
    console.warn('teamwork graph sync skipped', e.message);
  }
}

/** Keys among these that the viewer can open; empty when we cannot tell (never a ghost lozenge). */
async function viewerCanSee(keys) {
  if (!keys.length) return [];
  try {
    return (await visibleIssues(keys, { asUser: true, fields: 'summary' })).map((i) => i.key);
  } catch {
    return [];
  }
}

/**
 * Collapsed-state lozenge on the Jira issue context panel, most important first:
 * a decision conflict, then "Fix was reverted" / "Fixed before", then "Related work", then "Aligned".
 * Lozenges that name other issues are shown only if the viewer can open at least one of them.
 */
export async function issueContextStatus(payload) {
  const key = payload?.extension?.issue?.key;
  let check = key ? await getCheck('issue', key) : null;
  const ledger = key ? await ledgerMeta() : null;
  // never checked, or checked before the ledger last changed
  if (key && (check ? ledger?.version && check.ledgerVersion !== ledger.version : await hasDecisions())) {
    check = (await checkIssue(key).catch(() => null)) || check;
  }
  const open = openConflicts(check);
  const conflicts = open.filter((f) => f.verdict === 'conflict').length;
  const possible = open.filter((f) => f.verdict === 'possible').length;
  const aligned = (check?.findings || []).filter((f) => f.verdict === 'aligned').length;
  const intentional = (check?.findings || []).some((f) => f.acknowledged);
  if (conflicts) return lozenge(`${conflicts} conflict${conflicts > 1 ? 's' : ''}`, 'removed');
  if (possible) return lozenge('Check decisions', 'moved');

  if (key) {
    const fixes = await getExpiring(`fixes:${key}`).catch(() => null);
    const likely = (fixes?.matches || []).filter((m) => m.likely).map((m) => m.key);
    const seen = await viewerCanSee(likely);
    if (seen.length) {
      const reverted = seen.some((k) => DID_NOT_HOLD.has(fixes.outcomes?.[k]));
      return lozenge(reverted ? 'Fix was reverted' : 'Fixed before', reverted ? 'moved' : 'inprogress');
    }
    const overlap = await getExpiring(`overlap:issue:${key}`).catch(() => null);
    const relatedKeys = (overlap?.matches || []).filter((m) => m.kind === 'issue').map((m) => m.key);
    if ((await viewerCanSee(relatedKeys)).length) return lozenge('Related work', 'new');
  }
  if (aligned) return lozenge('Aligned', 'success');
  return lozenge(intentional ? 'Exception noted' : 'No conflicts', 'default');
}

function lozenge(label, type) {
  return { status: { type: 'lozenge', value: { label, type } } };
}
