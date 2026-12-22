// When a decision stops applying (replaced, deprecated or deleted), the issues it flagged are
// checked again in the background, so their comment, their status and their JQL property stop
// quoting a decision that is no longer in force.

import { listOpenChecks, onLedgerChange } from '../store/index.js';
import { startJob } from './jobs.js';

const MAX_ISSUES = 500;

onLedgerChange(async (saved, deletedIds) => {
  const gone = new Set([...deletedIds, ...saved.filter((d) => d.status === 'superseded' || d.status === 'deprecated').map((d) => d.id)]);
  if (!gone.size) return;
  const keys = (await listOpenChecks()).filter((c) => c.kind === 'issue' && c.findings.some((f) => gone.has(f.decisionId))).map((c) => c.id);
  if (keys.length) await startJob('recheck', { keys: keys.slice(0, MAX_ISSUES) });
});
