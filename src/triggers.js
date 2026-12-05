// Product event triggers and the issue-context status lozenge.

import { getCheck, getSettings, listDecisions } from './store/index.js';
import { checkIssue, checkPage, openConflicts } from './services/checker.js';
import { getPage } from './services/atlassian.js';
import { ingestPage, importFromConfluence } from './services/ingest.js';

const RELEVANT_FIELDS = new Set(['summary', 'description', 'labels', 'component', 'components']);

export async function onIssueEvent(event) {
  const key = event?.issue?.key;
  if (!key) return;
  if (event.eventType === 'avi:jira:updated:issue') {
    const items = event.changelog?.items || [];
    if (items.length && !items.some((i) => RELEVANT_FIELDS.has(String(i.field || i.fieldId || '').toLowerCase()))) return;
  }
  if (!(await listDecisions()).length) return;
  try {
    await checkIssue(key, { comment: true, actor: event.atlassianId || null });
  } catch (e) {
    console.error(`check ${key} failed`, e.message);
  }
}

export async function onPageEvent(event) {
  const content = event?.content;
  if (!content?.id || (content.type && content.type !== 'page') || event.selfGenerated) return;
  const settings = await getSettings();
  try {
    const page = await getPage(content.id);
    await ingestPage(page.id, { page });
    if (settings.checkPages && (await listDecisions()).length) await checkPage(page.id, { page });
  } catch (e) {
    console.error(`page ${content.id} failed`, e.message);
  }
}

/** Daily safety net for missed page events: re-import labelled decision pages. */
export async function dailySync() {
  const settings = await getSettings();
  try {
    const res = await importFromConfluence({ labels: settings.scanLabels, includeRecent: false, max: 40 });
    console.log(`daily sync: ${res.pagesScanned} pages, ${res.created} new, ${res.updated} updated`);
  } catch (e) {
    console.warn('daily sync skipped', e.message);
  }
}

/** Collapsed-state lozenge on the Jira issue context panel. */
export async function issueContextStatus(payload) {
  const key = payload?.extension?.issue?.key;
  let check = key ? await getCheck('issue', key) : null;
  if (!check && key && (await listDecisions()).length) {
    check = await checkIssue(key).catch(() => null);
  }
  const open = openConflicts(check);
  const conflicts = open.filter((f) => f.verdict === 'conflict').length;
  const possible = open.filter((f) => f.verdict === 'possible').length;
  const aligned = (check?.findings || []).filter((f) => f.verdict === 'aligned').length;
  const intentional = (check?.findings || []).some((f) => f.acknowledged);
  let value = { label: intentional ? 'Exception noted' : 'No conflicts', type: 'default' };
  if (conflicts) value = { label: `${conflicts} conflict${conflicts > 1 ? 's' : ''}`, type: 'removed' };
  else if (possible) value = { label: 'Check decisions', type: 'moved' };
  else if (aligned) value = { label: 'Aligned', type: 'success' };
  return { status: { type: 'lozenge', value } };
}
