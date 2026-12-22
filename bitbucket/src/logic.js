// The companion app's merge check, without Forge APIs (index.js passes them in), so it can be
// tested from the main repo. It reads the pull request and the dependency manifests in its diff,
// asks Precedent's web trigger, comments when there is something new to say, and returns the
// merge check verdict: fail on a conflict, pass on anything else.
//
// It fails open: if Precedent cannot be reached, the check passes and says so. A decision ledger
// outage should not stop a team from shipping; admins who disagree can make the check Required
// and watch its message.

const MANIFESTS = [
  /(^|\/)package\.json$/,
  /(^|\/)composer\.json$/,
  /(^|\/)(requirements[^/]*|constraints[^/]*)\.txt$/,
  /(^|\/)(pyproject\.toml|Pipfile|Cargo\.toml)$/,
  /(^|\/)go\.mod$/,
  /(^|\/)pom\.xml$/,
  /(^|\/)build\.gradle(\.kts)?$/,
  /(^|\/)Gemfile$/,
  /(^|\/)pubspec\.yaml$/,
  /\.csproj$/,
  /(^|\/)(Dockerfile[^/]*|[^/]+\.dockerfile)$/i,
  /(^|\/)(docker-)?compose[^/]*\.ya?ml$/,
  /\.tf$/,
];

export const isManifest = (path) => MANIFESTS.some((re) => re.test(String(path || '')));

/** Only the dependency manifests of a diff, so a huge pull request still fits in one request. */
export function keepManifestSections(diff, max = 300 * 1024) {
  const sections = String(diff || '').split(/^(?=diff --git )/m);
  const kept = sections.filter((s) => {
    const m = /^diff --git a\/(.+?) b\/(.+)$/m.exec(s);
    return m && (isManifest(m[2]) || isManifest(m[1]));
  });
  return kept.join('').slice(0, max);
}

const ids = (list) => (list || []).map((x) => x.decisionId).filter(Boolean);

/**
 * Precedent's answer as a merge check result: {success, message}.
 * @param {{diffRead?: boolean}} [opts] false when Bitbucket did not return the diff
 */
export function mergeCheckResult(res, { diffRead = true } = {}) {
  if (!res?.ok) return { success: true, message: 'Precedent could not reach the decision ledger, so this check is not blocking.' };
  const conflicts = ids(res.conflicts);
  const possible = ids(res.possible);
  if (conflicts.length) return { success: false, message: `Contradicts ${conflicts.join(', ')} in the decision ledger. See the Precedent comment.` };
  if (possible.length) return { success: true, message: `Worth checking ${possible.join(', ')} in the decision ledger.` };
  if (!diffRead) return { success: true, message: 'The title and description are consistent with the decision ledger. Bitbucket did not return the diff, so dependencies were not checked.' };
  return { success: true, message: 'Consistent with the decision ledger.' };
}

/**
 * @param {{workspace: {uuid: string}, repository: {uuid: string, name?: string}, pullrequest: {id: number}, trigger?: string}} event
 * @param {{config: Function, getPullRequest: Function, getDiff: Function, askPrecedent: Function, postComment: Function, getState: Function, setState: Function}} deps
 * @returns {Promise<{success: boolean, message: string}>}
 */
export async function runMergeCheck(event, deps) {
  const cfg = await deps.config();
  if (!cfg?.url || !cfg?.key) {
    return { success: true, message: 'Precedent is not connected yet. A workspace admin can connect it under Workspace settings > Forge Apps > Precedent.' };
  }
  const ws = event?.workspace?.uuid;
  const repo = event?.repository?.uuid;
  const prId = event?.pullrequest?.id;
  let res = null;
  let diffRead = true;
  try {
    const pr = await deps.getPullRequest(ws, repo, prId);
    const diff = await deps.getDiff(ws, repo, prId).catch((e) => {
      console.warn('could not read the diff', e?.message || e);
      diffRead = false;
      return '';
    });
    res = await deps.askPrecedent(cfg, {
      pullRequest: {
        id: pr?.id ?? prId,
        title: pr?.title || '',
        description: pr?.description || pr?.summary?.raw || '',
        url: pr?.links?.html?.href || null,
        author: pr?.author?.display_name || null,
      },
      repository: { uuid: repo, name: event?.repository?.name || event?.repository?.full_name || null },
      diff: keepManifestSections(diff),
      trigger: event?.trigger || null,
    });
  } catch (e) {
    console.warn('Precedent check failed', e?.message || e);
    res = null;
  }
  // comment while the PR is open, once per new decision it touches; never at merge time. A
  // failure here (storage, comment API) must not hide the verdict, so it only logs.
  if (res?.ok && res.markdown && event?.trigger !== 'on-merge') {
    try {
      const now = [...ids(res.conflicts), ...ids(res.possible)];
      const key = commentStateKey(repo, prId);
      const before = new Set(String((await deps.getState(key)) || '').split(',').filter(Boolean));
      if (now.some((id) => !before.has(id))) {
        await deps.postComment(res.markdown, { ws, repo, prId });
        await deps.setState(key, [...new Set([...before, ...now])].sort().join(','));
      }
    } catch (e) {
      console.warn('could not comment on the pull request', e?.message || e);
    }
  }
  return mergeCheckResult(res, { diffRead });
}

/**
 * Storage key for the decisions already commented on a pull request. Bitbucket UUIDs come in
 * braces ("{…}"), which Forge storage keys do not allow, so only key-safe characters are kept.
 */
export function commentStateKey(repo, prId) {
  const safe = (v) => String(v ?? '').replace(/[^a-zA-Z0-9._-]/g, '') || 'unknown';
  return `commented:${safe(repo)}:${safe(prId)}`;
}

/** Is this the address of a Forge web trigger? (the only place the key may be sent) */
export function isWebTriggerUrl(url) {
  return /^https:\/\/[a-z0-9-]+\.hello\.atlassian-dev\.net\/[\w\-/]+$/i.test(String(url || '').trim());
}
