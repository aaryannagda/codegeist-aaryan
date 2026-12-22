// Long-running work (backlog scans, Confluence imports, re-checks) on a Forge async events queue, in
// self-chaining batches of 25, so a scan of thousands of issues never hits the 25-second limit
// of a UI resolver. Progress lives in job:<id>; the Decision Ledger polls it.

import { Queue } from '@forge/events';
import { getExpiring, setExpiring } from '../store/index.js';

export const SCAN_QUEUE = 'precedent-scan-queue';
export const BATCH = 25;
const JOB_DAYS = 7;

let queue = null;
function scanQueue() {
  if (!queue) queue = new Queue({ key: SCAN_QUEUE });
  return queue;
}

const newJobId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export async function getJob(jobId) {
  return jobId ? getExpiring(`job:${jobId}`) : null;
}

export async function saveJob(job) {
  const { expiresAt: _drop, ...rest } = job;
  await setExpiring(`job:${job.id}`, { ...rest, updatedAt: new Date().toISOString() }, JOB_DAYS);
  return job;
}

/** Queue the next batch of a job. */
export async function pushBatch(body, delayInSeconds = 1) {
  return scanQueue().push([{ body, delayInSeconds }]);
}

/**
 * Start a queued job.
 * @param {'backlog' | 'confluence' | 'recheck' | 'graph-sync'} kind
 * @param {{jql?: string, cql?: string, keys?: string[], total?: number|null, actor?: string|null, max?: number}} params
 */
export async function startJob(kind, { jql, cql, keys, total = null, actor = null, max = 2000 } = {}) {
  const job = {
    id: newJobId(),
    kind,
    status: 'queued',
    scanned: 0,
    total,
    conflicts: 0,
    created: 0,
    updated: 0,
    errors: 0,
    retries: 0,
    conflictKeys: [],
    startedBy: actor,
    startedAt: new Date().toISOString(),
    max,
    ...(keys ? { keys } : {}),
  };
  await saveJob(job);
  await pushBatch({ jobId: job.id, kind, jql: jql || null, cql: cql || null, cursor: null }, 0);
  return job;
}
