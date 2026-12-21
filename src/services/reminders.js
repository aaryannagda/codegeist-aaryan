// Review-by reminders. Every day, decisions whose review date is near (or past) get one Jira task
// in the project an admin picked, assigned to the decision's owner, so "revisit this in a year"
// actually happens. One task per decision and review date: moving the date opens a new one later.

import { dueForReview, reviewTaskFields } from '../engine/reviews.js';
import { claimOnce, deleteKey, getKey, getSettings, listDecisions, logActivity, setFlag } from '../store/index.js';
import { createIssue, projectIssueTypes } from './atlassian.js';
import { ledgerUrl } from './graphConnector.js';

/** Decisions due for review, for the ledger and for agents. */
export async function reviewsDue({ settings } = {}) {
  const s = settings || (await getSettings());
  return dueForReview(await listDecisions(), { leadDays: s.reviewLeadDays || 14 });
}

async function issueTypeFor(projectKey, wanted) {
  const types = (await projectIssueTypes(projectKey)).filter((t) => !t.subtask);
  const pick = types.find((t) => t.name.toLowerCase() === String(wanted || '').toLowerCase()) || types.find((t) => /^task$/i.test(t.name)) || types[0];
  if (!pick) throw new Error(`Project ${projectKey} has no issue type Precedent can create`);
  return pick;
}

/**
 * Open review tasks for decisions that are due. No-op unless an admin set reviewTaskProject.
 * @returns {Promise<{created: string[], skipped: number, failed: number}>}
 */
export async function runReviewReminders({ settings, now = Date.now() } = {}) {
  const s = settings || (await getSettings());
  const out = { created: [], skipped: 0, failed: 0 };
  if (!s.reviewTaskProject) return out;
  const due = dueForReview(await listDecisions(), { now, leadDays: s.reviewLeadDays || 14 });
  if (!due.length) return out;
  const url = await ledgerUrl();
  let type = null;
  for (const item of due) {
    const claimKey = `review:${item.decision.id}:${item.reviewBy}`;
    // claimed before creating, so two daily runs can never open two tasks
    if (!(await claimOnce(claimKey, { at: new Date(now).toISOString() }))) {
      out.skipped += 1;
      continue;
    }
    try {
      type ??= await issueTypeFor(s.reviewTaskProject, s.reviewTaskType);
      const f = reviewTaskFields(item.decision, { reviewBy: item.reviewBy, ledgerUrl: url });
      const fields = {
        project: { key: s.reviewTaskProject },
        issuetype: { id: type.id },
        summary: f.summary,
        description: f.description,
        labels: f.labels,
        duedate: item.reviewBy,
      };
      const assignee = item.decision.ownerAccountId || item.decision.createdBy;
      let created;
      try {
        created = await createIssue(assignee ? { ...fields, assignee: { accountId: assignee } } : fields);
      } catch (e) {
        // the owner may not be assignable in that project, or the screen may lack a due date
        if (e.status !== 400) throw e;
        const { duedate: _d, ...plain } = fields;
        created = await createIssue(plain);
      }
      await setFlag(claimKey, { at: new Date(now).toISOString(), issueKey: created.key });
      out.created.push(created.key);
      await logActivity({ type: 'review-task-created', decisionId: item.decision.id, title: item.decision.title, target: created.key });
    } catch (e) {
      out.failed += 1;
      console.warn(`could not open a review task for ${item.decision.id}`, e.message);
      // let tomorrow's run try again
      await deleteKey(`claim:${claimKey}`).catch(() => {});
    }
  }
  return out;
}

/** The review task already opened for a decision's current review date, if any. */
export async function reviewTaskFor(d) {
  if (!d?.reviewBy) return null;
  const claim = await getKey(`review:${d.id}:${String(d.reviewBy).slice(0, 10)}`);
  return claim?.issueKey || null;
}
