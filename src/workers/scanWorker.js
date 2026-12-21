// Consumer of precedent-scan-queue: one batch of 25 issues (backlog scan) or 25 pages
// (Confluence import) per invocation, then it queues the next batch one second later.
// Rate limited by Jira or Confluence: it asks Forge to retry the same batch after Retry-After.

import { InvocationError, InvocationErrorCode } from '@forge/events';
import { checkIssue, openConflicts } from '../services/checker.js';
import { currentIndex } from '../services/decisions.js';
import { getPage, searchIssuesPage, searchPagesPage } from '../services/atlassian.js';
import { ingestPage } from '../services/ingest.js';
import { BATCH, getJob, pushBatch, saveJob } from '../services/jobs.js';
import { logActivity } from '../store/index.js';
import { syncAllDecisions } from '../services/graphConnector.js';

/** Teamwork Graph full sync, queued when an admin connects Precedent (setObjects takes 100 at a time). */
async function graphSyncBatch(job) {
  const res = await syncAllDecisions({ full: true });
  job.scanned = res.sent;
  job.errors = res.rejected;
  return null;
}

async function backlogBatch(job, body) {
  const page = await searchIssuesPage(body.jql, { max: BATCH, nextPageToken: body.cursor || undefined });
  await currentIndex(); // warm the matcher once for the batch
  for (let i = 0; i < page.issues.length; i += 5) {
    const checks = await Promise.all(
      page.issues.slice(i, i + 5).map((issue) =>
        checkIssue(issue.key, { issue, comment: false, actor: job.startedBy }).catch((e) => {
          if (e.status === 429) throw e;
          return { error: e.message, id: issue.key };
        })
      )
    );
    for (const c of checks) {
      if (c.error) job.errors += 1;
      else if (openConflicts(c).some((f) => f.verdict === 'conflict')) {
        job.conflicts += 1;
        if (job.conflictKeys.length < 50) job.conflictKeys.push(c.id);
      }
    }
  }
  job.scanned += page.issues.length;
  return page.nextPageToken || null;
}

async function confluenceBatch(job, body) {
  const page = await searchPagesPage(body.cql, { limit: BATCH, cursor: body.cursor });
  for (const p of page.pages) {
    try {
      const full = await getPage(p.id);
      const res = await ingestPage(full.id, { page: full });
      for (const d of res.decisions) {
        if (d.created) job.created += 1;
        if (d.updated) job.updated += 1;
      }
    } catch (e) {
      if (e.status === 429) throw e;
      job.errors += 1;
    }
  }
  job.scanned += page.pages.length;
  return page.pages.length ? page.cursor : null;
}

/**
 * @param {{body: {jobId: string, kind: 'backlog'|'confluence', jql?: string, cql?: string, cursor?: string|null}, retryContext?: object}} event
 */
export async function scanWorker(event) {
  const body = event?.body || event?.payload || {};
  const job = await getJob(body.jobId);
  if (!job || job.status === 'done' || job.status === 'cancelled') return;
  job.status = 'running';
  let next;
  try {
    if (body.kind === 'graph-sync') next = await graphSyncBatch(job);
    else next = body.kind === 'confluence' ? await confluenceBatch(job, body) : await backlogBatch(job, body);
  } catch (e) {
    if (e.status === 429) {
      // the same batch again once Atlassian lets us; the checks are idempotent
      job.retries += 1;
      await saveJob(job);
      return new InvocationError({
        retryAfter: Math.max(1, Math.min(900, Number(e.retryAfter) || 10)),
        retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST,
        retryData: { cursor: body.cursor || null },
      });
    }
    job.status = 'failed';
    job.error = String(e.message || e).slice(0, 300);
    await saveJob(job);
    return;
  }
  if (next && job.scanned < (job.max || 2000)) {
    await saveJob(job);
    await pushBatch({ ...body, cursor: next }, 1);
    return;
  }
  job.status = 'done';
  job.finishedAt = new Date().toISOString();
  await saveJob(job);
  if (job.kind === 'graph-sync') await logActivity({ type: 'graph-synced', count: job.scanned, rejected: job.errors });
  else if (job.kind === 'backlog') await logActivity({ type: 'backlog-scanned', count: job.scanned, conflicts: job.conflicts, by: job.startedBy || null });
  else await logActivity({ type: 'confluence-imported', count: job.scanned, created: job.created, updated: job.updated, by: job.startedBy || null });
}
