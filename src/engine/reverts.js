// Did a past fix hold? Three signals, read without any LLM:
//   1. pull requests linked to the past bug: a merged `Revert "<title>"` means the fix was reverted;
//      rollback wording in a hand-written PR, or a revert still open, only *suggests* it
//   2. the bug's status history: Done, then reopened
//   3. issue links: a later bug "is caused by" or is a "regression of" this one
//   4. deployments of the fix (Teamwork Graph): a deployment that was rolled back
// When none fires the answer is "No revert detected", never "the fix held": absence of a
// signal is not proof.

const REVERT_TITLE_RE = /^\s*revert\s+["“'](.+?)["”']\s*$/i;
const ROLLBACK_RE = /\b(?:revert(?:s|ed|ing)?|roll(?:ed|ing)?[\s-]?back|rollback|undo(?:es|ne)?|back(?:ed|ing)?[\s-]?out|backout)\b/i;
const REGRESSION_LINK_RE = /\b(?:caused by|causes|regression|regressed|broke|breaks|introduced by)\b/i;

// Bitbucket writes `Revert "Title (pull request #4)"`; squash merges add `(#4)` to the title itself
const PR_NUMBER_RE = /\s*\((?:pull request\s*)?#\d+\)\s*$/i;
const plainTitle = (t) => String(t || '').replace(PR_NUMBER_RE, '').trim().toLowerCase();

export const OUTCOME_LABELS = {
  reverted: 'Fix was reverted',
  rolled_back: 'Fix deployment was rolled back',
  reopened: 'Reopened after it was fixed',
  regressed: 'A later bug traces back to it',
  possible_revert: 'A pull request may have rolled it back',
  no_revert_detected: 'No revert detected',
};

/**
 * @param {{title?: string, status?: string}} pr status: OPEN, MERGED or DECLINED when the tool reports it
 * @param {string[]} [fixTitles] titles of the PRs that fixed the bug, to tie a revert to its fix
 * @returns {'reverted' | 'possible_revert' | null}
 */
export function classifyPullRequest(pr, fixTitles = []) {
  const title = String(pr?.title || '');
  const status = String(pr?.status || '').toUpperCase();
  if (status === 'DECLINED') return null; // never took effect
  const exact = REVERT_TITLE_RE.exec(title);
  if (exact) {
    if (status === 'OPEN') return 'possible_revert';
    if (!fixTitles.length) return 'reverted';
    const inner = plainTitle(exact[1]);
    return fixTitles.some((t) => plainTitle(t) === inner) ? 'reverted' : 'possible_revert';
  }
  return ROLLBACK_RE.test(title) ? 'possible_revert' : null;
}

/**
 * A transition out of Done after the bug was resolved.
 * @param {{at: string, from: string, to: string, fromId?: string, toId?: string}[]} transitions oldest first
 * @param {Record<string, string>} [categories] status id -> category key ('done' etc.)
 * @returns {{at: string, from: string, to: string} | null} the last reopening
 */
export function lastReopen(transitions, categories = {}) {
  const isDone = (id, name) => (id && categories[String(id)] ? categories[String(id)] === 'done' : /\b(?:done|closed|resolved|fixed|complete[d]?)\b/i.test(String(name || '')));
  let last = null;
  for (const t of transitions || []) {
    if (isDone(t.fromId, t.from) && !isDone(t.toId, t.to)) last = { at: t.at, from: t.from, to: t.to };
  }
  return last;
}

/**
 * Links that point at a later regression: "is caused by", "regression of", "broke".
 * @param {{label?: string, type?: string, key?: string}[]} links
 */
export function regressionLinks(links) {
  return (links || []).filter((l) => l.key && REGRESSION_LINK_RE.test(`${l.label || ''} ${l.type || ''}`)).map((l) => ({ key: l.key, label: l.label || l.type }));
}

/**
 * What happened after a past bug was fixed, strongest signal first.
 * @param {{prs?: {title: string, url?: string, status?: string}[], transitions?: object[], categories?: object, links?: object[], deployments?: {state?: string, environment?: string, environmentType?: string, at?: string}[]}} signals
 * @returns {{state: keyof OUTCOME_LABELS, label: string, evidence: string[], revertPrs: object[], shipped: {environment: string, at: string} | null}}
 */
export function fixOutcome({ prs = [], transitions = [], categories = {}, links = [], deployments = [] } = {}) {
  const fixTitles = prs.filter((p) => !REVERT_TITLE_RE.test(p.title || '') && !ROLLBACK_RE.test(p.title || '')).map((p) => p.title);
  const revertPrs = [];
  let possible = false;
  for (const pr of prs) {
    const kind = classifyPullRequest(pr, fixTitles);
    if (kind === 'reverted') revertPrs.push({ ...pr, kind });
    else if (kind === 'possible_revert') {
      possible = true;
      revertPrs.push({ ...pr, kind });
    }
  }
  const reopen = lastReopen(transitions, categories);
  const rolledBack = (deployments || []).filter((d) => String(d.state || '').toUpperCase() === 'ROLLED_BACK');
  const regressions = regressionLinks(links);
  const evidence = [];
  let state = 'no_revert_detected';
  if (revertPrs.some((p) => p.kind === 'reverted')) {
    state = 'reverted';
    evidence.push(...revertPrs.filter((p) => p.kind === 'reverted').map((p) => `Pull request “${p.title}”`));
  } else if (rolledBack.length) state = 'rolled_back';
  else if (reopen) state = 'reopened';
  else if (regressions.length) state = 'regressed';
  else if (possible) state = 'possible_revert';
  if (rolledBack.length) evidence.push(...rolledBack.map((d) => `Deployment to ${d.environment || 'an environment'} rolled back${d.at ? ` ${String(d.at).slice(0, 10)}` : ''}`));
  if (reopen) evidence.push(`Reopened ${String(reopen.at).slice(0, 10)} (${reopen.from} → ${reopen.to})`);
  if (regressions.length) evidence.push(...regressions.map((r) => `${r.label}: ${r.key}`));
  if (state === 'possible_revert') evidence.push(...revertPrs.map((p) => `Pull request “${p.title}”`));
  return { state, label: OUTCOME_LABELS[state], evidence, revertPrs, shipped: lastProductionDeployment(deployments) };
}

/**
 * The last successful production deployment, for "the fix shipped on ...". Not proof it held.
 * @param {{state?: string, environment?: string, environmentType?: string, at?: string}[]} deployments
 */
export function lastProductionDeployment(deployments) {
  const ok = (deployments || [])
    .filter((d) => String(d.state || '').toUpperCase() === 'SUCCESSFUL' && String(d.environmentType || '').toUpperCase() === 'PRODUCTION')
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  return ok.length ? { environment: ok[0].environment || 'production', at: ok[0].at || null } : null;
}

/** Outcome states that mean the fix did not hold. */
export const DID_NOT_HOLD = new Set(['reverted', 'rolled_back', 'reopened']);
