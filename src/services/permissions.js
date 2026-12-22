// Ledger governance without new scopes. In 'open' mode anyone can edit the ledger. In
// 'admins-only' mode anyone can still propose changes and note exceptions, but editing, deleting,
// accepting or superseding decisions (and changing settings) needs a Jira administrator or a
// project administrator. Checked server-side on every call, as the signed-in user
// (GET /rest/api/3/mypermissions, covered by read:jira-work).

import { getSettings } from '../store/index.js';
import { myPermissions } from './atlassian.js';

const CACHE_MS = 5 * 60e3;
const cache = new Map();

/** Tests only. */
export function resetPermissionCache() {
  cache.clear();
}

/** The user's admin permissions, cached for five minutes per account (never for a caller we cannot name). */
async function adminRights(accountId) {
  const hit = accountId && cache.get(accountId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  try {
    const perms = await myPermissions(['ADMINISTER', 'ADMINISTER_PROJECTS']);
    const value = { site: Boolean(perms.ADMINISTER), project: Boolean(perms.ADMINISTER_PROJECTS) };
    if (accountId) cache.set(accountId, { at: Date.now(), value });
    return value;
  } catch (e) {
    console.warn('permission check failed', e.message);
    return { site: false, project: false };
  }
}

/** Is this user a Jira admin or a project admin? They govern the ledger. */
export async function isAdmin(accountId) {
  const rights = await adminRights(accountId);
  return rights.site || rights.project;
}

/** Is this user a Jira admin? Needed for what affects the whole site: AI that is billed, and the pull request key. */
export async function isSiteAdmin(accountId) {
  return (await adminRights(accountId)).site;
}

/**
 * What this user may do with the ledger.
 * @returns {Promise<{mode: 'open'|'admins-only', canManage: boolean, isAdmin: boolean}>}
 */
export async function ledgerPermissions(accountId, settings) {
  const s = settings || (await getSettings());
  const mode = s.governanceMode === 'admins-only' ? 'admins-only' : 'open';
  // the admin check is only needed when it changes something
  const admin = mode === 'admins-only' ? await isAdmin(accountId) : false;
  return { mode, canManage: mode === 'open' || admin, isAdmin: admin };
}

export const NOT_ALLOWED =
  'Only Jira administrators and project administrators can change decisions on this site. You can still propose a change or mark an issue as an intentional exception.';
